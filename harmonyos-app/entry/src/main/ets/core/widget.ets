import { buildDecisionQueue, countPendingDecisions } from './decisions';
import { convertedAmount, convertTotals } from './money';
import { projectUpcomingCharges } from './projection';
import { PlanQuotaWindow, QuotaAssessment, QuotaReading, assessQuota, compareQuotaUrgency, isAllowedQuotaWindow } from './quota';
import { localDateInZone, toEpochMs } from './timezone';
import {
  FxRate, Subscription, SubscriptionTerm, WidgetComposition, WidgetCharge, WidgetDecision, WidgetQuota, WidgetSnapshot
} from './types';

/** Max charges embedded in a snapshot (keeps widget payloads small). */
export const WIDGET_MAX_CHARGES = 16;

/** A snapshot older than this is shown as stale even on the same day. */
export const WIDGET_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** Max plan limits embedded in a snapshot. */
export const WIDGET_MAX_QUOTAS = 4;

/** Compare incoming ranked quotas with the capped list already published to widgets. */
export function sameWidgetQuotas(next: WidgetQuota[], current: WidgetQuota[]): boolean {
  const count = Math.min(next.length, WIDGET_MAX_QUOTAS);
  if (current.length !== count) return false;
  for (let i = 0; i < count; i++) {
    const a = next[i];
    const b = current[i];
    if (a.name !== b.name || a.window !== b.window || a.remainingFraction !== b.remainingFraction ||
      a.state !== b.state || a.resetAtUtc !== b.resetAtUtc || a.runsOutAtUtc !== b.runsOutAtUtc) return false;
  }
  return true;
}

export interface WidgetSnapshotInput {
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  fxRates: FxRate[];
  displayCurrency: string;
  displayZone: string;
  nowUtc: string | number | Date;
  previousRev?: number;
  /** Plan-limit readings (weekly/monthly only on HarmonyOS). */
  quotas?: QuotaReading[];
}

function buildWidgetQuotas(readings: QuotaReading[], subs: Subscription[], nowMs: number): WidgetQuota[] {
  const best = new Map<string, QuotaAssessment>();
  for (const r of readings) {
    if (!isAllowedQuotaWindow(r.window as string)) continue;
    const sub = subs.find((s) => s.id === r.subscriptionId && s.status === 'active');
    if (!sub) continue;
    const assessed = assessQuota(r, nowMs);
    const prev = best.get(sub.id);
    if (!prev || compareQuotaUrgency(assessed, prev) < 0) {
      best.set(sub.id, assessed);
    }
  }
  const list: QuotaAssessment[] = [];
  best.forEach((a: QuotaAssessment) => {
    list.push(a);
  });
  list.sort(compareQuotaUrgency);
  return list.slice(0, WIDGET_MAX_QUOTAS).map((a): WidgetQuota => {
    const sub = subs.find((s) => s.id === a.reading.subscriptionId);
    return {
      name: sub ? sub.name : '订阅',
      window: a.reading.window as PlanQuotaWindow,
      remainingFraction: a.remainingFraction,
      state: a.state,
      resetAtUtc: a.resetAtUtc,
      runsOutAtUtc: a.runsOutAtUtc
    };
  });
}

/**
 * Persisted widget snapshot. Carries absolute dates and `asOfUtc` so a widget
 * rendered tomorrow can tell it is showing yesterday's numbers.
 */
export function buildWidgetSnapshot(input: WidgetSnapshotInput): WidgetSnapshot {
  const nowMs = toEpochMs(input.nowUtc);
  const today = localDateInZone(nowMs, input.displayZone);
  const live = input.subscriptions.filter((s) => !s.deletedAtUtc);
  const projection = projectUpcomingCharges({ subscriptions: live, terms: input.terms, todayLocalDate: today });
  const conversion = convertTotals(projection.totals, input.displayCurrency, input.fxRates, today);
  const first = projection.charges[0];
  const queue = buildDecisionQueue(live, today);
  const upcomingCharges: WidgetCharge[] = projection.charges.slice(0, WIDGET_MAX_CHARGES).map((c): WidgetCharge => {
    const convertedMinor = conversion.missingCurrencies.includes(c.currency) ? null :
      convertedAmount(c.amountMinor, c.currency, input.displayCurrency, input.fxRates, today);
    return { localDate: c.localDate, name: c.name, amountMinor: c.amountMinor, currency: c.currency, convertedMinor };
  });
  // Aggregates come from the full projection; `upcomingCharges` is only a capped display list.
  const chargeDateCounts: Record<string, number> = {};
  const byName = new Map<string, bigint>();
  for (const c of projection.charges) {
    chargeDateCounts[c.localDate] = (chargeDateCounts[c.localDate] ?? 0) + 1;
    const minor = conversion.missingCurrencies.includes(c.currency) ? null :
      convertedAmount(c.amountMinor, c.currency, input.displayCurrency, input.fxRates, today);
    if (minor !== null) byName.set(c.name, (byName.get(c.name) ?? 0n) + BigInt(minor));
  }
  const composition: WidgetComposition[] = [];
  byName.forEach((value: bigint, name: string) => composition.push({ name: name, convertedMinor: Number(value) }));
  composition.sort((a, b) => b.convertedMinor - a.convertedMinor || a.name.localeCompare(b.name));
  const urgent = queue.find((e) => e.needsAction);
  const nextDecision: WidgetDecision | null = urgent
    ? {
        name: urgent.name,
        targetLocalDate: urgent.cancelByLocalDate ?? urgent.nextRenewalLocalDate,
        kind: urgent.cancelByLocalDate ? 'cancel_by' : 'renewal',
        daysLeft: urgent.daysUntilCancelBy ?? urgent.daysUntilRenewal,
      }
    : null;
  const snapshot: WidgetSnapshot = {
    snapshotRev: (input.previousRev ?? 0) + 1,
    asOfUtc: new Date(nowMs).toISOString(),
    displayZone: input.displayZone,
    nextDueLocalDate: first?.localDate ?? null,
    nextDueName: first?.name ?? null,
    upcoming30dTotals: projection.totals,
    convertedTotal:
      projection.totals.length === 0
        ? null
        : { currency: input.displayCurrency, amountMinor: conversion.partialConvertedMinor, complete: conversion.complete },
    pendingDecisionsCount: countPendingDecisions(queue),
    stale: false,
    upcomingCharges,
    chargeDateCounts,
    nextDecision,
    composition,
    missingCurrencies: conversion.missingCurrencies,
  };
  if (input.quotas) {
    snapshot.quotas = buildWidgetQuotas(input.quotas, live, nowMs);
  }
  return snapshot;
}

/** Stale when the display-zone day has rolled over since `asOf`, or the snapshot is too old. */
export function isSnapshotStale(snapshot: WidgetSnapshot, nowUtc: string | number | Date, maxAgeMs = WIDGET_MAX_AGE_MS): boolean {
  const now = toEpochMs(nowUtc);
  const asOf = toEpochMs(snapshot.asOfUtc);
  if (now - asOf > maxAgeMs) return true;
  return localDateInZone(now, snapshot.displayZone) !== localDateInZone(asOf, snapshot.displayZone);
}

export function withStaleness(snapshot: WidgetSnapshot, nowUtc: string | number | Date, maxAgeMs = WIDGET_MAX_AGE_MS): WidgetSnapshot {
  const stale = isSnapshotStale(snapshot, nowUtc, maxAgeMs);
  snapshot.stale = stale;
  return snapshot;
}
