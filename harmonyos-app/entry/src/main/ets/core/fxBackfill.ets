import { isValidLocalDate } from './localDate';
import { isValidCurrencyCode, isValidRateString } from './money';
import { BackupBundle, FxRate, LocalDate, SubscriptionTerm } from './types';

export interface FxBackfillTarget {
  baseCurrency: string;
  quoteCurrency: string;
  targetDate: LocalDate;
}

export function fxRateKey(base: string, quote: string, date: LocalDate): string {
  return `${base}:${quote}:${date}`;
}

export function hasExactFxRate(rates: FxRate[], base: string, quote: string, date: LocalDate): boolean {
  return rates.some((rate) => rate.baseCurrency === base && rate.quoteCurrency === quote &&
    rate.effectiveDate === date && isValidRateString(rate.rateDecimalStr));
}

export function missingFxTargets(book: BackupBundle, today: LocalDate, projectedCurrencies: string[]): FxBackfillTarget[] {
  const quote = book.displayCurrency;
  if (!isValidCurrencyCode(quote) || !isValidLocalDate(today)) return [];
  const known = new Set<string>();
  for (const rate of book.fxRates) {
    if (rate.quoteCurrency === quote && isValidRateString(rate.rateDecimalStr)) {
      known.add(fxRateKey(rate.baseCurrency, quote, rate.effectiveDate));
    }
  }
  const targets: FxBackfillTarget[] = [];
  const addTarget = (base: string, date: LocalDate): void => {
    if (base === quote || !isValidCurrencyCode(base) || !isValidLocalDate(date) || date > today) return;
    const key = fxRateKey(base, quote, date);
    if (known.has(key)) return;
    known.add(key);
    targets.push({ baseCurrency: base, quoteCurrency: quote, targetDate: date });
  };

  const currentTerms = new Map<string, SubscriptionTerm>();
  for (const term of book.terms) {
    if (term.effectiveFromLocalDate > today) continue;
    const current = currentTerms.get(term.subscriptionId);
    if (!current || term.effectiveFromLocalDate >= current.effectiveFromLocalDate) {
      currentTerms.set(term.subscriptionId, term);
    }
  }
  for (const currency of projectedCurrencies) addTarget(currency, today);
  for (const sub of book.subscriptions) {
    if (sub.status !== 'active' || sub.deletedAtUtc) continue;
    const term = currentTerms.get(sub.id);
    if (term) addTarget(term.currency, today);
  }
  for (const payment of book.payments ?? []) addTarget(payment.currency, payment.paidLocalDate);
  for (const sub of book.subscriptions) {
    if (sub.status !== 'active' || sub.deletedAtUtc) continue;
    const term = currentTerms.get(sub.id);
    if (term) addTarget(term.currency, term.effectiveFromLocalDate);
  }
  return targets;
}
