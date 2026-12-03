import { advanceRenewal } from './cycle';
import { addDays, compareLocalDate } from './localDate';
import { sumByCurrency } from './money';
import { cycleRuleOf, isBillable, termAt } from './terms';
import { LocalDate, MoneyAmount, Subscription, SubscriptionTerm } from './types';

export interface UpcomingCharge {
  subscriptionId: string;
  name: string;
  localDate: LocalDate;
  amountMinor: number;
  currency: string;
  termId: string;
  billingZone: string;
}

export interface UpcomingProjection {
  fromLocalDate: LocalDate;
  /** Inclusive. */
  toLocalDate: LocalDate;
  charges: UpcomingCharge[];
  totals: MoneyAmount[];
}

const MAX_OCCURRENCES_PER_SUB = 1_000;

/**
 * Expected charges in the inclusive window `[today, today + windowDays]` (SPEC §3.3).
 * `today` is the dashboard day in `displayZone`; each renewal is the provider's local
 * date in its `billingZone`, compared as calendar dates. A weekly plan may hit
 * several times; each occurrence is priced by the term in force on that date.
 * This is an expectation, never "already spent".
 */
export interface ProjectionInput {
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  todayLocalDate: LocalDate;
  windowDays?: number;
}

export function projectUpcomingCharges(input: ProjectionInput): UpcomingProjection {
  const from = input.todayLocalDate;
  const to = addDays(from, input.windowDays ?? 30);
  const charges: UpcomingCharge[] = [];

  for (const sub of input.subscriptions) {
    if (!isBillable(sub)) continue;
    let cur = sub.nextRenewalLocalDate;
    for (let i = 0; i < MAX_OCCURRENCES_PER_SUB && compareLocalDate(cur, to) <= 0; i++) {
      const term = termAt(sub.id, input.terms, cur);
      if (!term) break;
      if (compareLocalDate(cur, from) >= 0) {
        charges.push({
          subscriptionId: sub.id,
          name: sub.name,
          localDate: cur,
          amountMinor: term.amountMinor,
          currency: term.currency,
          termId: term.id,
          billingZone: sub.billingZone,
        });
      }
      cur = advanceRenewal(cur, cycleRuleOf(sub, term));
    }
  }

  charges.sort((a, b) => compareLocalDate(a.localDate, b.localDate) || a.name.localeCompare(b.name) || (a.subscriptionId < b.subscriptionId ? -1 : 1));
  return { fromLocalDate: from, toLocalDate: to, charges, totals: sumByCurrency(charges.map((charge): MoneyAmount => ({ currency: charge.currency, amountMinor: charge.amountMinor }))) };
}
