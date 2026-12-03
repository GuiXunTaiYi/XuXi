import { BackupBundle, FxRate } from './types';

// Fixed reference values for one unit of each currency, in CNY.
const CNY_PER_UNIT = new Map<string, number>([
  ['CNY', 1], ['USD', 7.2], ['EUR', 7.8], ['GBP', 9.3], ['JPY', 0.048],
  ['HKD', 0.922], ['TWD', 0.225], ['KRW', 0.0052], ['SGD', 5.36], ['AUD', 4.66], ['CAD', 5.1]
]);

export function offlineReferenceRate(base: string, quote: string): string | null {
  const baseValue = CNY_PER_UNIT.get(base);
  const quoteValue = CNY_PER_UNIT.get(quote);
  if (baseValue === undefined || quoteValue === undefined) return null;
  return (baseValue / quoteValue).toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

function sameFxKey(rate: FxRate, other: FxRate | null): boolean {
  return other !== null && rate.baseCurrency === other.baseCurrency && rate.quoteCurrency === other.quoteCurrency &&
    rate.effectiveDate === other.effectiveDate;
}

export function updateManualFxRate(rates: FxRate[], previous: FxRate | null, next: FxRate | null): FxRate[] {
  const remaining = rates.filter((rate) => !sameFxKey(rate, previous) && !sameFxKey(rate, next));
  return next === null ? remaining : remaining.concat([next]);
}

export function resetManualFxRates(book: BackupBundle): void {
  // Reference rates are built in and never stored in the ledger.
  book.fxRates = [];
}
