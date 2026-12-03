import { advanceRenewal, CycleRule } from './cycle';
import { pickSubscription } from './validation';
import { localDateInZone, toEpochMs } from './timezone';
import { addDays, compareLocalDate, diffDays } from './localDate';
import { LocalDate, Subscription, SubscriptionTerm } from './types';

/** Terms of one subscription, oldest first. */
export function termsFor(subscriptionId: string, terms: SubscriptionTerm[]): SubscriptionTerm[] {
  return terms
    .filter((t) => t.subscriptionId === subscriptionId)
    .sort((a, b) => compareLocalDate(a.effectiveFromLocalDate, b.effectiveFromLocalDate) || (a.id < b.id ? -1 : 1));
}

/**
 * The price version in force on `date`: the latest term effective on/before it.
 * Dates before the first term fall back to the earliest term so a charge is never
 * silently dropped. Returns null when the subscription has no terms at all.
 */
export function termAt(subscriptionId: string, terms: SubscriptionTerm[], date: LocalDate): SubscriptionTerm | null {
  const list = termsFor(subscriptionId, terms);
  if (list.length === 0) return null;
  let chosen = list[0];
  for (const t of list) {
    if (compareLocalDate(t.effectiveFromLocalDate, date) <= 0) chosen = t;
  }
  return chosen;
}

/** Same effective-date and ID ordering as termAt, in one pass for a whole list. */
export function termsAt(terms: SubscriptionTerm[], date: LocalDate): Map<string, SubscriptionTerm> {
  const selected = new Map<string, SubscriptionTerm>();
  for (const term of terms) {
    const previous = selected.get(term.subscriptionId);
    if (!previous) {
      selected.set(term.subscriptionId, term);
      continue;
    }
    const order = compareLocalDate(term.effectiveFromLocalDate, previous.effectiveFromLocalDate) ||
      (term.id < previous.id ? -1 : term.id > previous.id ? 1 : 0);
    const effective = term.effectiveFromLocalDate <= date;
    const previousEffective = previous.effectiveFromLocalDate <= date;
    if (effective ? (!previousEffective || order > 0) : (!previousEffective && order < 0)) {
      selected.set(term.subscriptionId, term);
    }
  }
  return selected;
}

export function cycleRuleOf(sub: Subscription, term: SubscriptionTerm): CycleRule {
  return {
    anchorDay: sub.anchorDay,
    monthEndPolicy: sub.monthEndPolicy,
    cycleUnit: term.cycleUnit,
    cycleInterval: term.cycleInterval,
  };
}

/** A subscription that will actually charge again. */
export function isBillable(sub: Subscription): boolean {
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
  terms: SubscriptionTerm[],
  nowUtc: string | number | Date,
): Subscription {
  if (!isBillable(sub)) return sub;
  const today = localDateInZone(nowUtc, sub.billingZone);
  if (compareLocalDate(sub.nextRenewalLocalDate, today) >= 0) return sub;
  let next = sub.nextRenewalLocalDate;
  for (let i = 0; i < MAX_ROLL_STEPS && compareLocalDate(next, today) < 0; i++) {
    const term = termAt(sub.id, terms, next);
    if (!term) return sub;
    next = advanceRenewal(next, cycleRuleOf(sub, term));
  }
  const cancelBy = sub.cancelByLocalDate ? addDays(next, diffDays(sub.nextRenewalLocalDate, sub.cancelByLocalDate)) : null;
  const updated = pickSubscription(sub);
  updated.nextRenewalLocalDate = next;
  updated.cancelByLocalDate = cancelBy;
  updated.renewalAtUtc = null;
  updated.updatedAtUtc = new Date(toEpochMs(nowUtc)).toISOString();
  return updated;
}

export { advanceRenewal };
