import { advanceRenewal, retreatRenewal } from './cycle';
import { addDays, compareLocalDate, isValidLocalDate, parseLocalDate } from './localDate';
import { toSafeNumber, convertedAmount, sumByCurrency } from './money';
import { cycleRuleOf, isBillable, termAt } from './terms';
import { localDateInZone } from './timezone';
import { FxRate, LocalDate, MoneyAmount, PaymentEvent, Subscription, SubscriptionTerm } from './types';

/*
 * Recorded payments (`payment_events`). These are the only source for "spent":
 * a projection is never presented as money already paid.
 */

/** Rebuild from the field whitelist so nothing else rides along. */
export function pickPayment(v: PaymentEvent): PaymentEvent {
  return {
    id: v.id,
    subscriptionId: v.subscriptionId,
    paidLocalDate: v.paidLocalDate,
    amountMinor: v.amountMinor,
    currency: v.currency,
    billingOccurrence: v.billingOccurrence ?? null,
    note: v.note,
    createdAtUtc: v.createdAtUtc,
  };
}

export interface PaymentSummary {
  /** First and last day of the month containing `monthOf`. */
  fromLocalDate: LocalDate;
  toLocalDate: LocalDate;
  count: number;
  targetCurrency: string;
  /** Totals in the currencies actually paid. */
  originalTotals: MoneyAmount[];
  /** Per currency, only the payments that had no rate (never overlaps the converted part). */
  unconvertedTotals: MoneyAmount[];
  /** True only when every payment could be converted. */
  complete: boolean;
  /** Present only when complete; an incomplete sum is never shown as the total. */
  convertedMinor: number | null;
  partialConvertedMinor: number;
  missingCurrencies: string[];
}

interface MonthBounds { from: LocalDate; to: LocalDate }

function monthBounds(date: LocalDate): MonthBounds {
  const parts = parseLocalDate(date);
  const year = parts.year;
  const month = parts.month;
  const from = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const nextMonth = month === 12 ? `${String(year + 1).padStart(4, '0')}-01-01` : `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-01`;
  return { from, to: addDays(nextMonth, -1) };
}

/**
 * Recorded spend for the calendar month containing `monthOf`. Each payment is
 * converted at the manual rate in force on the day it was paid; a payment with
 * no such rate stays in its own currency and is never counted as 0.
 */
export interface PaymentSummaryInput {
  payments: PaymentEvent[];
  monthOf: LocalDate;
  displayCurrency: string;
  fxRates: FxRate[];
}

export function summarizeMonthPayments(input: PaymentSummaryInput): PaymentSummary {
  const bounds = monthBounds(input.monthOf);
  const from = bounds.from;
  const to = bounds.to;
  const inMonth = input.payments.filter((p) => compareLocalDate(p.paidLocalDate, from) >= 0 && compareLocalDate(p.paidLocalDate, to) <= 0);
  const target = input.displayCurrency;
  let converted = 0n;
  const unconverted: PaymentEvent[] = [];
  for (const p of inMonth) {
    const amount = convertedAmount(p.amountMinor, p.currency, target, input.fxRates, p.paidLocalDate);
    if (amount === null || converted + BigInt(amount) > BigInt(Number.MAX_SAFE_INTEGER)) {
      unconverted.push(p);
      continue;
    }
    converted += BigInt(amount);
  }
  const partial = toSafeNumber(converted);
  const unconvertedTotals = sumByCurrency(unconverted.map((p): MoneyAmount => ({ currency: p.currency, amountMinor: p.amountMinor })));
  const complete = unconverted.length === 0;
  return {
    fromLocalDate: from,
    toLocalDate: to,
    count: inMonth.length,
    targetCurrency: target,
    originalTotals: sumByCurrency(inMonth.map((p): MoneyAmount => ({ currency: p.currency, amountMinor: p.amountMinor }))),
    unconvertedTotals,
    complete,
    convertedMinor: complete ? partial : null,
    partialConvertedMinor: partial,
    missingCurrencies: unconvertedTotals.map((t) => t.currency),
  };
}

export interface UnconfirmedCharge {
  subscriptionId: string;
  name: string;
  /** The renewal date that has passed (billingZone calendar date). */
  billingOccurrence: LocalDate;
  /** Expected amount from the price version in force on that date. */
  amountMinor: number;
  currency: string;
}

export const chargeKey = (subscriptionId: string, occurrence: LocalDate) => `${subscriptionId}:${occurrence}`;

/**
 * Id for a payment that settles a known renewal. Deterministic, so confirming the
 * same renewal in two tabs (or twice) yields one record, not two.
 */
export const occurrencePaymentId = (subscriptionId: string, occurrence: LocalDate) => `occ:${subscriptionId}:${occurrence}`;

const MAX_STEPS_BACK = 400;

/**
 * Renewals that have already passed in the last `lookbackDays` (before `today`)
 * and have neither a recorded payment nor a dismissal. Only subscriptions that
 * auto-renew are asked about, and never for dates before the subscription was
 * added. Each step back is verified by stepping forward again, so a cycle change
 * between price versions never invents a date.
 */
export interface UnconfirmedChargesInput {
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  payments: PaymentEvent[];
  dismissed?: readonly string[];
  todayLocalDate: LocalDate;
  lookbackDays?: number;
}

export function findUnconfirmedCharges(input: UnconfirmedChargesInput): UnconfirmedCharge[] {
  const earliest = addDays(input.todayLocalDate, -(input.lookbackDays ?? 14));
  const settled = new Set<string>(input.dismissed ?? []);
  for (const p of input.payments) if (p.billingOccurrence) settled.add(chargeKey(p.subscriptionId, p.billingOccurrence));
  const out: UnconfirmedCharge[] = [];

  for (const sub of input.subscriptions) {
    if (!isBillable(sub)) continue;
    const created = localDateInZone(sub.createdAtUtc, sub.billingZone);
    let cur = sub.nextRenewalLocalDate;
    for (let i = 0; i < MAX_STEPS_BACK; i++) {
      const curTerm = termAt(sub.id, input.terms, cur);
      if (!curTerm) break;
      const prev = retreatRenewal(cur, cycleRuleOf(sub, curTerm));
      const prevTerm = termAt(sub.id, input.terms, prev);
      if (!prevTerm || advanceRenewal(prev, cycleRuleOf(sub, prevTerm)) !== cur) break;
      if (compareLocalDate(prev, earliest) < 0 || compareLocalDate(prev, created) < 0) break;
      if (compareLocalDate(prev, input.todayLocalDate) < 0 && !settled.has(chargeKey(sub.id, prev))) {
        out.push({ subscriptionId: sub.id, name: sub.name, billingOccurrence: prev, amountMinor: prevTerm.amountMinor, currency: prevTerm.currency });
      }
      cur = prev;
    }
  }
  return out.sort((a, b) => compareLocalDate(b.billingOccurrence, a.billingOccurrence) || a.name.localeCompare(b.name));
}
