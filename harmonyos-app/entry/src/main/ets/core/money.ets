import { compareLocalDate } from './localDate';
import { STORE_OFFLINE } from './edition';
import { offlineReferenceRate } from './offlineFx';
import { FxRate, LocalDate, MoneyAmount } from './types';

/**
 * Money is always integer minor units. FX conversion is fixed-point BigInt math:
 * the decimal rate string is parsed exactly and the result rounded half-up
 * (half away from zero) to the target currency's minor unit.
 */

/** ISO 4217 minor-unit exponents that differ from the default of 2. */
const ZERO_DECIMALS = " BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF ";
const THREE_DECIMALS = " BHD IQD JOD KWD LYD OMR TND ";

/**
 * Largest amount accepted anywhere (10^12 minor units, e.g. 10 billion dollars).
 * Far below 2^53, so sums over a month of daily charges and FX conversion stay exact.
 */
export const MAX_AMOUNT_MINOR = 1_000_000_000_000;

export function isValidAmountMinor(v: number): boolean {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= MAX_AMOUNT_MINOR;
}

export function isValidCurrencyCode(code: string): boolean {
  return typeof code === 'string' && /^[A-Z]{3}$/.test(code);
}

export function currencyExponent(currency: string): number {
  const code = ' ' + currency.toUpperCase() + ' ';
  if (ZERO_DECIMALS.includes(code)) return 0;
  return THREE_DECIMALS.includes(code) ? 3 : 2;
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

export interface ParsedDecimal {
  digits: bigint;
  scale: number;
}

/** Parse a non-negative decimal string such as `'7.25'` or `'0.1380'` without floats. */
export function parseDecimal(value: string): ParsedDecimal {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) throw new RangeError(`Invalid decimal string: ${value}`);
  const frac = m[2] ?? '';
  return { digits: BigInt((m[1] ?? '0') + frac), scale: frac.length };
}

export function isValidRateString(value: string): boolean {
  if (typeof value !== 'string') return false;
  try {
    return parseDecimal(value).digits > 0n;
  } catch {
    return false;
  }
}

/** Round `num / den` half away from zero (den > 0). */
export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new RangeError('Denominator must be positive');
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const q = abs / den;
  const r = abs % den;
  const rounded = r * 2n >= den ? q + 1n : q;
  return neg ? -rounded : rounded;
}

export function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`Amount exceeds safe integer range: ${value}`);
  }
  return Number(value);
}

/** Convert minor units of `from` into minor units of `to` with `1 from = rate to`. */
export function convertMinor(amountMinor: number, from: string, to: string, rateDecimalStr: string): number {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError(`amountMinor must be a safe integer: ${amountMinor}`);
  const rate = parseDecimal(rateDecimalStr);
  const num = BigInt(amountMinor) * rate.digits * pow10(currencyExponent(to));
  const den = pow10(rate.scale) * pow10(currencyExponent(from));
  return toSafeNumber(divRoundHalfUp(num, den));
}

/** Bound new manual rates and ensure the largest accepted subscription price still converts safely. */
export function isSafeManualFxRate(value: string, base: string, quote: string): boolean {
  if (!/^\d{1,7}(?:\.\d{1,6})?$/.test(value)) return false;
  const rate = Number(value);
  if (rate <= 0 || rate > 1_000_000) return false;
  try {
    convertMinor(MAX_AMOUNT_MINOR, base, quote, value);
    return true;
  } catch (_) {
    return false;
  }
}

/** Values outside the safe integer range remain available in their original currency. */
export function convertedAmount(amount: number, base: string, quote: string, rates: FxRate[], asOf?: LocalDate): number | null {
  if (base === quote) return amount;
  const rate = resolvedFxRate(rates, base, quote, asOf);
  if (!rate) return null;
  try {
    return convertMinor(amount, base, quote, rate);
  } catch (_) {
    return null;
  }
}

/** Sum amounts per currency (BigInt accumulator), sorted by currency code. */
export function sumByCurrency(items: MoneyAmount[]): MoneyAmount[] {
  const acc = new Map<string, bigint>();
  for (const it of items) {
    acc.set(it.currency, (acc.get(it.currency) ?? 0n) + BigInt(it.amountMinor));
  }
  const result: MoneyAmount[] = [];
  acc.forEach((amount: bigint, currency: string) => {
    result.push({ currency: currency, amountMinor: toSafeNumber(amount) });
  });
  return result.sort((a, b) => compareLocalDate(a.currency, b.currency));
}

/**
 * Pick the direct `base → quote` rate. When `asOf` is given, only rates effective
 * on/before it qualify and the latest wins. Inverse rates are NOT derived: a
 * missing direction is reported as missing, never guessed.
 */
export function selectRate(rates: FxRate[], base: string, quote: string, asOf?: LocalDate): FxRate | null {
  let best: FxRate | null = null;
  for (const r of rates) {
    if (r.baseCurrency !== base || r.quoteCurrency !== quote) continue;
    if (!isValidRateString(r.rateDecimalStr)) continue;
    if (asOf && r.effectiveDate && compareLocalDate(r.effectiveDate, asOf) > 0) continue;
    if (!best || compareLocalDate(r.effectiveDate ?? '0000-00-00', best.effectiveDate ?? '0000-00-00') >= 0) best = r;
  }
  return best;
}

export function resolvedFxRate(rates: FxRate[], base: string, quote: string, asOf?: LocalDate,
  storeOffline: boolean = STORE_OFFLINE): string | null {
  return selectRate(rates, base, quote, asOf)?.rateDecimalStr ??
    (storeOffline ? offlineReferenceRate(base, quote) : null);
}

export interface ConversionResult {
  targetCurrency: string;
  /** True only when every currency could be converted. */
  complete: boolean;
  /** Present only when `complete` — an incomplete total is never presented as the total. */
  convertedMinor: number | null;
  /** Sum of the convertible part (equals `convertedMinor` when complete). */
  partialConvertedMinor: number;
  missingCurrencies: string[];
  unconvertedTotals: MoneyAmount[];
  /** Original-currency totals, always available for itemised display. */
  originalTotals: MoneyAmount[];
}

export function convertTotals(
  items: MoneyAmount[],
  targetCurrency: string,
  rates: FxRate[],
  asOf?: LocalDate,
): ConversionResult {
  const originalTotals = sumByCurrency(items);
  let converted = 0n;
  const unconvertedTotals: MoneyAmount[] = [];
  for (const t of originalTotals) {
    const amount = convertedAmount(t.amountMinor, t.currency, targetCurrency, rates, asOf);
    if (amount === null || converted + BigInt(amount) > BigInt(Number.MAX_SAFE_INTEGER)) {
      unconvertedTotals.push(t);
      continue;
    }
    converted += BigInt(amount);
  }
  const partial = toSafeNumber(converted);
  const complete = unconvertedTotals.length === 0;
  return {
    targetCurrency,
    complete,
    convertedMinor: complete ? partial : null,
    partialConvertedMinor: partial,
    missingCurrencies: unconvertedTotals.map((t) => t.currency),
    unconvertedTotals,
    originalTotals,
  };
}

/** Exact decimal string for display/editing, e.g. 1999 USD → `'19.99'`, 980 JPY → `'980'`. */
export function minorToDecimalString(amountMinor: number, currency: string): string {
  const exp = currencyExponent(currency);
  const neg = amountMinor < 0;
  const digits = String(Math.abs(amountMinor)).padStart(exp + 1, '0');
  const body = exp === 0 ? digits : `${digits.slice(0, -exp)}.${digits.slice(-exp)}`;
  return neg ? `-${body}` : body;
}

/**
 * Parse user input in major units (`'19.99'`, `'20'`, `'1,299.5'`) into minor units.
 * Returns null for invalid input or more fraction digits than the currency allows.
 */
export function parseMajorToMinor(input: string, currency: string): number | null {
  const cleaned = input.replace(/[,\s_]/g, '');
  const m = /^(\d+)(?:\.(\d*))?$/.exec(cleaned);
  if (!m) return null;
  const exp = currencyExponent(currency);
  const frac = m[2] ?? '';
  if (frac.length > exp) return null;
  const value = BigInt((m[1] ?? '0') + frac.padEnd(exp, '0'));
  if (value > BigInt(MAX_AMOUNT_MINOR)) return null;
  return Number(value);
}

/** Locale-aware currency label. Display-only: the float here never feeds back into math. */
export function formatMinor(amountMinor: number, currency: string): string {
  const exp = currencyExponent(currency);
  const decimal = minorToDecimalString(amountMinor, currency);
  if (Math.abs(amountMinor) > 100_000_000_000_000) return currency + ' ' + decimal;
  const value = Number(decimal);
  try {
    return new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).format(value);
  } catch {
    return `${currency} ${minorToDecimalString(amountMinor, currency)}`;
  }
}
