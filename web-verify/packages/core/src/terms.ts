import { advanceRenewal, type CycleRule } from './cycle';
import { localDateInZone, toEpochMs } from './timezone';
import { addDays, compareLocalDate, diffDays } from './localDate';
import type { LocalDate, Subscription, SubscriptionTerm } from './types';

/** Terms of one subscription, oldest first. */
export function termsFor(subscriptionId: string, terms: readonly SubscriptionTerm[]): SubscriptionTerm[] {
  return terms
    .filter((t) => t.subscriptionId === subscriptionId)
    .sort((a, b) => compareLocalDate(a.effectiveFromLocalDate, b.effectiveFromLocalDate) || (a.id < b.id ? -1 : 1));
}

/**
 * The price version in force on `date`: the latest term effective on/before it.
 * Dates before the first term fall back to the earliest term so a charge is never
 * silently dropped. Returns null when the subscription has no terms at all.
 */
export function termAt(subscriptionId: string, terms: readonly SubscriptionTerm[], date: LocalDate): SubscriptionTerm | null {
  const list = termsFor(subscriptionId, terms);
  if (list.length === 0) return null;
  let chosen = list[0]!;
  for (const t of list) {
    if (compareLocalDate(t.effectiveFromLocalDate, date) <= 0) chosen = t;
  }
  return chosen;
}

export function cycleRuleOf(sub: Pick<Subscription, 'anchorDay' | 'monthEndPolicy'>, term: Pick<SubscriptionTerm, 'cycleUnit' | 'cycleInterval'>): CycleRule {
  return {
    anchorDay: sub.anchorDay,
    monthEndPolicy: sub.monthEndPolicy,
    cycleUnit: term.cycleUnit,
    cycleInterval: term.cycleInterval,
  };
}

/** A subscription that will actually charge again. */
export function isBillable(sub: Pick<Subscription, 'status' | 'autoRenew' | 'decisionState' | 'deletedAtUtc'>): boolean {
  return sub.status === 'active' && sub.autoRenew && sub.decisionState !== 'cancel_confirmed' && !sub.deletedAtUtc;
}

const MAX_ROLL_STEPS = 10_000;

/**
 * If `nextRenewalLocalDate` is already over **in the subscription's own billingZone**,
 * roll it forward to the first renewal on/after that zone's today. Deliberately
 * independent of displayZone, so changing the display zone never rewrites billing dates.
 * Each step uses the price version (cycle) in force on that date, exactly like the
 * 30-day projection. The cancel-by date keeps its lead time. Returns the same object
 * when unchanged.
 */
export function rollForwardSubscription(
  sub: Subscription,
  terms: readonly SubscriptionTerm[],
  nowUtc: string | number | Date,
): Subscription {
  const today = localDateInZone(nowUtc, sub.billingZone);
  if (!isBillable(sub) || compareLocalDate(sub.nextRenewalLocalDate, today) >= 0) return sub;
  let next = sub.nextRenewalLocalDate;
  for (let i = 0; i < MAX_ROLL_STEPS && compareLocalDate(next, today) < 0; i++) {
    const term = termAt(sub.id, terms, next);
    if (!term) return sub;
    next = advanceRenewal(next, cycleRuleOf(sub, term));
  }
  const cancelBy = sub.cancelByLocalDate ? addDays(next, diffDays(sub.nextRenewalLocalDate, sub.cancelByLocalDate)) : null;
  return {
    ...sub,
    nextRenewalLocalDate: next,
    cancelByLocalDate: cancelBy,
    // Exact charge instant belonged to the old cycle.
    renewalAtUtc: null,
    updatedAtUtc: new Date(toEpochMs(nowUtc)).toISOString(),
  };
}

export { advanceRenewal };
