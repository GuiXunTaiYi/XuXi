import { compareLocalDate, formatLocalDate, isValidLocalDate } from './localDate';
import { isValidRateString } from './money';
import { LocalDate } from './types';

export interface ParsedFxQuote {
  rateDecimalStr: string;
  rateDate: LocalDate;
  provider: string;
}

interface FrankfurterPayload {
  date?: string;
  rates?: Record<string, number>;
}

interface ErApiPayload {
  result?: string;
  time_last_update_unix?: number;
  rates?: Record<string, number>;
}

/**
 * Formats a positive finite numeric rate as a plain decimal string (never exponential notation)
 * compatible with `isValidRateString()` / BigInt fixed-point `parseDecimal()`.
 */
export function formatFxRateDecimal(rate: number): string | null {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0 || rate >= 1_000_000_000) {
    return null;
  }
  const decimals = rate >= 100 ? 4 : (rate >= 1 ? 4 : 6);
  let fixed = rate.toFixed(decimals);
  if (fixed.includes('.')) {
    fixed = fixed.replace(/0+$/, '').replace(/\.$/, '');
  }
  return isValidRateString(fixed) ? fixed : null;
}

export function parseFawazFxResponse(rawJson: string, baseCurrency: string, quoteCurrency: string): ParsedFxQuote | null {
  try {
    const obj = JSON.parse(rawJson) as Record<string, Object>;
    if (!obj || typeof obj !== 'object') return null;
    const baseLower = baseCurrency.trim().toLowerCase();
    const quoteLower = quoteCurrency.trim().toLowerCase();
    const quoteMap = obj[baseLower] as Record<string, number> | undefined;
    if (!quoteMap || typeof quoteMap !== 'object') return null;
    const formatted = formatFxRateDecimal(quoteMap[quoteLower]);
    if (!formatted) return null;
    const rawDate = typeof obj['date'] === 'string' ? (obj['date'] as string).trim() : '';
    if (!isValidLocalDate(rawDate)) return null;
    return {
      rateDecimalStr: formatted,
      rateDate: rawDate,
      provider: 'fawazahmed0'
    };
  } catch (_) {
    return null;
  }
}

export function parseFrankfurterFxResponse(rawJson: string, quoteCurrency: string): ParsedFxQuote | null {
  try {
    const obj = JSON.parse(rawJson) as FrankfurterPayload;
    if (!obj || typeof obj !== 'object' || !obj.rates) return null;
    const quoteUpper = quoteCurrency.trim().toUpperCase();
    const formatted = formatFxRateDecimal(obj.rates[quoteUpper]);
    if (!formatted) return null;
    const rawDate = typeof obj.date === 'string' ? obj.date.trim() : '';
    if (!isValidLocalDate(rawDate)) return null;
    return {
      rateDecimalStr: formatted,
      rateDate: rawDate,
      provider: 'frankfurter'
    };
  } catch (_) {
    return null;
  }
}

export function parseErApiFxResponse(rawJson: string, quoteCurrency: string, fallbackDate: LocalDate): ParsedFxQuote | null {
  try {
    const obj = JSON.parse(rawJson) as ErApiPayload;
    if (!obj || typeof obj !== 'object' || obj.result !== 'success' || !obj.rates) return null;
    const quoteUpper = quoteCurrency.trim().toUpperCase();
    const formatted = formatFxRateDecimal(obj.rates[quoteUpper]);
    if (!formatted) return null;
    let rateDate = fallbackDate;
    if (typeof obj.time_last_update_unix === 'number' && Number.isFinite(obj.time_last_update_unix) && obj.time_last_update_unix > 0) {
      const d = new Date(obj.time_last_update_unix * 1000);
      if (!Number.isNaN(d.getTime())) {
        const utcDate = formatLocalDate({
          year: d.getUTCFullYear(),
          month: d.getUTCMonth() + 1,
          day: d.getUTCDate()
        });
        if (isValidLocalDate(utcDate)) rateDate = utcDate;
      }
    }
    if (!isValidLocalDate(rateDate)) return null;
    return {
      rateDecimalStr: formatted,
      rateDate: rateDate,
      provider: 'open-er-api'
    };
  } catch (_) {
    return null;
  }
}

/**
 * Picks the persisted `effectiveDate` for a fetched FX quote.
 * Keeps `requestedDate` (clamped to `today`) when valid so `selectRate(..., requestedDate)`
 * and `selectRate(..., today)` both resolve consistently, even on weekends/holidays.
 */
export function resolveEffectiveFxDate(requestedDate: LocalDate, rateDate: LocalDate, today: LocalDate): LocalDate {
  if (isValidLocalDate(requestedDate)) {
    if (isValidLocalDate(today) && compareLocalDate(requestedDate, today) > 0) {
      return today;
    }
    return requestedDate;
  }
  if (isValidLocalDate(rateDate)) return rateDate;
  return today;
}
