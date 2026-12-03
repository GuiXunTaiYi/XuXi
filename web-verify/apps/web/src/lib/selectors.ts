import {
  buildDecisionQueue,
  convertTotals,
  findUnconfirmedCharges,
  projectUpcomingCharges,
  summarizeMonthPayments,
  sumByCurrency,
  termAt,
  type Subscription,
  type SubscriptionTerm,
} from '@subpulse/core';
import { useMemo } from 'react';
import { useStore } from './store';

export function useLiveSubscriptions(): Subscription[] {
  const { data } = useStore();
  return useMemo(() => data.subscriptions.filter((s) => !s.deletedAtUtc), [data.subscriptions]);
}

/** Everything the Today tab needs, derived from source data + display settings. */
export function useDashboard() {
  const { data, settings, today } = useStore();
  const live = useLiveSubscriptions();
  return useMemo(() => {
    const projection = projectUpcomingCharges({ subscriptions: live, terms: data.terms, todayLocalDate: today });
    const conversion = convertTotals(projection.totals, settings.displayCurrency, data.fxRates, today);
    const queue = buildDecisionQueue(live, today);
    return { projection, conversion, queue };
  }, [live, data.terms, data.fxRates, settings.displayCurrency, today]);
}

export function currentTerm(sub: Subscription, terms: readonly SubscriptionTerm[], today: string): SubscriptionTerm | null {
  // Price shown on cards = the price that will be charged at the next renewal.
  return termAt(sub.id, terms, sub.nextRenewalLocalDate < today ? today : sub.nextRenewalLocalDate);
}

/** Currencies used by active subscriptions that have no direct rate into the display currency. */
export function useMissingRates(): string[] {
  const { data, settings, today } = useStore();
  const live = useLiveSubscriptions();
  return useMemo(() => {
    const amounts = live
      .filter((s) => s.status === 'active')
      .map((s) => currentTerm(s, data.terms, today))
      .filter((t): t is SubscriptionTerm => !!t)
      .map((t) => ({ currency: t.currency, amountMinor: t.amountMinor }));
    return convertTotals(sumByCurrency(amounts), settings.displayCurrency, data.fxRates, today).missingCurrencies;
  }, [live, data.terms, data.fxRates, settings.displayCurrency, today]);
}

/** Recorded spend this month + renewals that passed without a record. */
export function usePayments() {
  const { data, settings, today } = useStore();
  const live = useLiveSubscriptions();
  return useMemo(() => {
    const month = summarizeMonthPayments({ payments: data.payments, monthOf: today, displayCurrency: settings.displayCurrency, fxRates: data.fxRates });
    const unconfirmed = findUnconfirmedCharges({ subscriptions: live, terms: data.terms, payments: data.payments, dismissed: data.dismissedCharges, todayLocalDate: today });
    return { month, unconfirmed, hasAny: data.payments.length > 0 };
  }, [data.payments, data.fxRates, data.terms, data.dismissedCharges, live, settings.displayCurrency, today]);
}
