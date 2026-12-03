import { compareLocalDate } from './localDate';
import type { LocalDate, MoneyAmount } from './types';

/**
 * Money is always integer minor units. FX conversion is fixed-point BigInt math:
 * the decimal rate string is parsed exactly and the result rounded half-up
 * (half away from zero) to the target currency's minor unit.
 */

/** ISO 4217 minor-unit exponents that differ from the default of 2. */
const MINOR_UNIT_OVERRIDES: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0,
  RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

/**
 * Largest amount accepted anywhere (10^12 minor units, e.g. 10 billion dollars).
 * Far below 2^53, so sums over a month of daily charges and FX conversion stay exact.
 */
export const MAX_AMOUNT_MINOR = 1_000_000_000_000;

export function isValidAmountMinor(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= MAX_AMOUNT_MINOR;
}

export function isValidCurrencyCode(code: unknown): code is string {
  return typeof code === 'string' && /^[A-Z]{3}$/.test(code);
}

export function currencyExponent(currency: string): number {
  return MINOR_UNIT_OVERRIDES[currency.toUpperCase()] ?? 2;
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

export function isValidRateString(value: unknown): value is string {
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

function toSafeNumber(value: bigint): number {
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

/** Sum amounts per currency (BigInt accumulator), sorted by currency code. */
export function sumByCurrency(items: readonly MoneyAmount[]): MoneyAmount[] {
  const acc = new Map<string, bigint>();
  for (const it of items) {
    acc.set(it.currency, (acc.get(it.currency) ?? 0n) + BigInt(it.amountMinor));
  }
  return [...acc.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, v]) => ({ currency, amountMinor: toSafeNumber(v) }));
}

export interface RateLike {
  baseCurrency: string;
  quoteCurrency: string;
  rateDecimalStr: string;
  effectiveDate?: LocalDate;
}

/**
 * Pick the direct `base → quote` rate. When `asOf` is given, only rates effective
 * on/before it qualify and the latest wins. Inverse rates are NOT derived: a
 * missing direction is reported as missing, never guessed.
 */
export function selectRate<R extends RateLike>(rates: readonly R[], base: string, quote: string, asOf?: LocalDate): R | null {
  let best: R | null = null;
  for (const r of rates) {
    if (r.baseCurrency !== base || r.quoteCurrency !== quote) continue;
    if (!isValidRateString(r.rateDecimalStr)) continue;
    if (asOf && r.effectiveDate && compareLocalDate(r.effectiveDate, asOf) > 0) continue;
    if (!best || compareLocalDate(r.effectiveDate ?? '0000-00-00', best.effectiveDate ?? '0000-00-00') >= 0) best = r;
  }
  return best;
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
  items: readonly MoneyAmount[],
  targetCurrency: string,
  rates: readonly RateLike[],
  asOf?: LocalDate,
): ConversionResult {
  const originalTotals = sumByCurrency(items);
  let converted = 0n;
  const unconvertedTotals: MoneyAmount[] = [];
  for (const t of originalTotals) {
    if (t.currency === targetCurrency) {
      converted += BigInt(t.amountMinor);
      continue;
    }
    const rate = selectRate(rates, t.currency, targetCurrency, asOf);
    if (!rate) {
      unconvertedTotals.push(t);
      continue;
    }
    converted += BigInt(convertMinor(t.amountMinor, t.currency, targetCurrency, rate.rateDecimalStr));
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
export function formatMinor(amountMinor: number, currency: string, locale = 'zh-CN', opts: { compact?: boolean } = {}): string {
  const exp = currencyExponent(currency);
  const value = Number(minorToDecimalString(amountMinor, currency));
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: opts.compact ? 0 : exp,
      maximumFractionDigits: exp,
    }).format(value);
  } catch {
    return `${currency} ${minorToDecimalString(amountMinor, currency)}`;
  }
}
