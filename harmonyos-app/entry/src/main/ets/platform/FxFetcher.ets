import lazy { http } from '@kit.NetworkKit';
import { STORE_OFFLINE } from 'entry/BuildProfile';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  ParsedFxQuote, parseErApiFxResponse, parseFawazFxResponse, parseFrankfurterFxResponse, resolveEffectiveFxDate
} from '../core/fxParse';
import { compareLocalDate, isValidLocalDate } from '../core/localDate';
import { isValidCurrencyCode } from '../core/money';
import { LocalDate } from '../core/types';

export interface FxFetchResult {
  rateDecimalStr: string;
  effectiveDate: LocalDate;
  rateDate: LocalDate;
  provider: string;
}

const LOG_DOMAIN = 0x0000;
const LOG_TAG = 'SubPulseFx';

async function httpGetText(url: string, timeoutMs: number = 5000): Promise<string | null> {
  if (STORE_OFFLINE) return null;
  const req = http.createHttp();
  try {
    const res = await req.request(url, {
      method: http.RequestMethod.GET,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      expectDataType: http.HttpDataType.STRING,
      header: {
        'Accept': 'application/json'
      }
    });
    if (res.responseCode === 200 && typeof res.result === 'string' && res.result.length > 0) {
      return res.result;
    }
    hilog.info(LOG_DOMAIN, LOG_TAG, 'fx GET status=%{public}d url=%{public}s', res.responseCode, url);
    return null;
  } catch (err) {
    hilog.info(LOG_DOMAIN, LOG_TAG, 'fx GET err=%{public}s url=%{public}s', (err as Error)?.message ?? String(err), url);
    return null;
  } finally {
    try {
      req.destroy();
    } catch (_) {}
  }
}

/**
 * Fetches an on-device reference exchange rate (`1 baseCurrency = rate quoteCurrency`)
 * for `requestedDate` (clamped to `today`). Latest endpoints are only used for today.
 */
export async function fetchFxRateForDate(
  baseCurrency: string,
  quoteCurrency: string,
  requestedDate: LocalDate,
  today: LocalDate
): Promise<FxFetchResult | null> {
  if (STORE_OFFLINE) return null;
  const base = baseCurrency.trim().toUpperCase();
  const quote = quoteCurrency.trim().toUpperCase();
  if (!isValidCurrencyCode(base) || !isValidCurrencyCode(quote) || base === quote) {
    return null;
  }
  if (!isValidLocalDate(today) || !isValidLocalDate(requestedDate)) return null;
  const queryDate = compareLocalDate(requestedDate, today) <= 0 ? requestedDate : today;
  const baseLower = base.toLowerCase();

  let parsed: ParsedFxQuote | null = null;

  // 1. Historical snapshot on cdn.jsdelivr (supports 160+ currencies incl. TWD/HKD/CNY)
  const fawazHist = await httpGetText(
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${queryDate}/v1/currencies/${baseLower}.json`
  );
  if (fawazHist) {
    const snapshot = parseFawazFxResponse(fawazHist, base, quote);
    if (snapshot?.rateDate === queryDate) parsed = snapshot;
  }

  // 2. Frankfurter ECB historical rates
  if (!parsed && base !== 'TWD' && quote !== 'TWD') {
    const frankHist = await httpGetText(
      `https://api.frankfurter.dev/v1/${queryDate}?base=${base}&symbols=${quote}`
    );
    if (frankHist) {
      const historical = parseFrankfurterFxResponse(frankHist, quote);
      if (historical && compareLocalDate(historical.rateDate, queryDate) <= 0) parsed = historical;
    }
  }

  // 3. Latest daily snapshot on cdn.jsdelivr (handles today before snapshot lands)
  if (!parsed && queryDate === today) {
    const fawazLatest = await httpGetText(
      `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${baseLower}.json`
    );
    if (fawazLatest) {
      const latest = parseFawazFxResponse(fawazLatest, base, quote);
      if (latest && compareLocalDate(latest.rateDate, today) <= 0) parsed = latest;
    }
  }

  // 4. ExchangeRate-API v6 open endpoint
  if (!parsed && queryDate === today) {
    const erRaw = await httpGetText(`https://open.er-api.com/v6/latest/${base}`);
    if (erRaw) {
      const latest = parseErApiFxResponse(erRaw, quote, today);
      if (latest && compareLocalDate(latest.rateDate, today) <= 0) parsed = latest;
    }
  }

  if (!parsed) return null;
  return {
    rateDecimalStr: parsed.rateDecimalStr,
    effectiveDate: resolveEffectiveFxDate(requestedDate, parsed.rateDate, today),
    rateDate: parsed.rateDate,
    provider: parsed.provider
  };
}
