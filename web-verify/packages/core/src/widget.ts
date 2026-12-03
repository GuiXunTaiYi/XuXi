import { buildDecisionQueue, countPendingDecisions } from './decisions';
import { convertMinor, convertTotals, selectRate } from './money';
import { projectUpcomingCharges } from './projection';
import { assessQuota, compareQuotaUrgency, type QuotaAssessment, type QuotaReading } from './quota';
import { localDateInZone, toEpochMs } from './timezone';
import type { FxRate, Subscription, SubscriptionTerm, WidgetCharge, WidgetDecision, WidgetQuota, WidgetSnapshot } from './types';

/** Max charges embedded in a snapshot (keeps widget payloads small). */
export const WIDGET_MAX_CHARGES = 16;

/** A snapshot older than this is shown as stale even on the same day. */
export const WIDGET_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** Max plan limits embedded in a snapshot. */
export const WIDGET_MAX_QUOTAS = 4;

export interface WidgetSnapshotInput {
  subscriptions: readonly Subscription[];
  terms: readonly SubscriptionTerm[];
  fxRates: readonly FxRate[];
  displayCurrency: string;
  displayZone: string;
  nowUtc: string | number | Date;
  previousRev?: number;
  /** Plan-limit readings; omit when there is no quota source at all. */
  quotas?: readonly QuotaReading[];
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
  const upcomingCharges: WidgetCharge[] = projection.charges.slice(0, WIDGET_MAX_CHARGES).map((c) => {
    let convertedMinor: number | null = null;
    if (c.currency === input.displayCurrency) convertedMinor = c.amountMinor;
    else {
      const rate = selectRate(input.fxRates, c.currency, input.displayCurrency, today);
      if (rate) convertedMinor = convertMinor(c.amountMinor, c.currency, input.displayCurrency, rate.rateDecimalStr);
    }
    return { localDate: c.localDate, name: c.name, amountMinor: c.amountMinor, currency: c.currency, convertedMinor };
  });
  // Aggregates come from the full projection; `upcomingCharges` is only a capped display list.
  const byName = new Map<string, bigint>();
  for (const c of projection.charges) {
    let minor: number | null = null;
    if (c.currency === input.displayCurrency) minor = c.amountMinor;
    else {
      const rate = selectRate(input.fxRates, c.currency, input.displayCurrency, today);
      if (rate) minor = convertMinor(c.amountMinor, c.currency, input.displayCurrency, rate.rateDecimalStr);
    }
    if (minor !== null) byName.set(c.name, (byName.get(c.name) ?? 0n) + BigInt(minor));
  }
  const composition = [...byName.entries()].map(([name, v]) => ({ name, convertedMinor: Number(v) })).sort((a, b) => b.convertedMinor - a.convertedMinor || a.name.localeCompare(b.name));
  const urgent = queue.find((e) => e.needsAction);
  const nextDecision: WidgetDecision | null = urgent
    ? {
        name: urgent.name,
        targetLocalDate: urgent.cancelByLocalDate ?? urgent.nextRenewalLocalDate,
        kind: urgent.cancelByLocalDate ? 'cancel_by' : 'renewal',
        daysLeft: urgent.daysUntilCancelBy ?? urgent.daysUntilRenewal,
      }
    : null;
  return {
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
    nextDecision,
    composition,
    missingCurrencies: conversion.missingCurrencies,
    ...(input.quotas ? { quotas: widgetQuotas(input.quotas, live, nowMs) } : {}),
  };
}

/** One line per active subscription: its weekly / monthly limit (the 5-hour window only when that is all there is). */
function widgetQuotas(readings: readonly QuotaReading[], subs: readonly Subscription[], nowMs: number): WidgetQuota[] {
  const best = new Map<string, QuotaAssessment>();
  for (const r of readings) {
    const sub = subs.find((s) => s.id === r.subscriptionId && s.status === 'active');
    if (!sub) continue;
    const prev = best.get(sub.id);
    if (prev && prev.reading.window !== 'five_hour') continue;
    if (prev && r.window === 'five_hour') continue;
    best.set(sub.id, assessQuota(r, nowMs));
  }
  return [...best.values()]
    .sort(compareQuotaUrgency)
    .slice(0, WIDGET_MAX_QUOTAS)
    .map((a) => ({
      name: subs.find((s) => s.id === a.reading.subscriptionId)!.name,
      window: a.reading.window,
      remainingFraction: a.remainingFraction,
      state: a.state,
      resetAtUtc: a.resetAtUtc,
      runsOutAtUtc: a.runsOutAtUtc,
    }));
}

/** Stale when the display-zone day has rolled over since `asOf`, or the snapshot is too old. */
export function isSnapshotStale(snapshot: Pick<WidgetSnapshot, 'asOfUtc' | 'displayZone'>, nowUtc: string | number | Date, maxAgeMs = WIDGET_MAX_AGE_MS): boolean {
  const now = toEpochMs(nowUtc);
  const asOf = toEpochMs(snapshot.asOfUtc);
  if (now - asOf > maxAgeMs) return true;
  return localDateInZone(now, snapshot.displayZone) !== localDateInZone(asOf, snapshot.displayZone);
}

export function withStaleness(snapshot: WidgetSnapshot, nowUtc: string | number | Date, maxAgeMs = WIDGET_MAX_AGE_MS): WidgetSnapshot {
  const stale = isSnapshotStale(snapshot, nowUtc, maxAgeMs);
  return stale === snapshot.stale ? snapshot : { ...snapshot, stale };
}
