import lazy { rcp } from '@kit.RemoteCommunicationKit';
import { STORE_OFFLINE } from 'entry/BuildProfile';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { common } from '@kit.AbilityKit';
import {
  RelayConnectionState, RelayCoverage, RelayHealth, RelayMe, RelayRedeem, RelayRefreshResult, RelaySyncIssue,
  RelayUsageDays, RelayWeekly, isRelayCredential,
  normalizeRelayOrigin, parseRelayCoverage, parseRelayHealth, parseRelayMe, parseRelayRedeem, parseRelayRefresh, parseRelayWeekly
} from '../core/relayParse';
import { offsetMinutesAt } from '../core/timezone';
import { readRelayTokenSync } from '../data/Store';

export class RelayClientError extends Error {
  readonly category: RelaySyncIssue;
  readonly httpStatus?: number;

  constructor(category: RelaySyncIssue, httpStatus?: number) {
    super(category);
    this.category = category;
    this.httpStatus = httpStatus;
  }
}

interface RedeemRequest {
  scope: 'usage:read';
  device_label: string;
  installation_id: string;
  pair_code: string;
}

async function requestRelay<Result extends Object>(origin: string, path: string, operation: string,
  parse: (json: string, receivedAtMs: number) => Result | null, token: string = '',
  payload?: RedeemRequest, refresh: boolean = false): Promise<Result> {
  if (STORE_OFFLINE) throw new RelayClientError('network');
  let session: rcp.Session | undefined;
  let request: rcp.Request | undefined;
  let status = 0;
  let category: RelaySyncIssue | 'ok' = 'ok';
  try {
    const base = normalizeRelayOrigin(origin);
    if (!base || ((refresh || token.length !== 0) && !isRelayCredential(token))) throw new RelayClientError('schema');

    const headers: rcp.RequestHeaders = { 'Accept': 'application/json' };
    if (token.length !== 0) headers['Authorization'] = `Bearer ${token}`;
    if (payload || refresh) headers['Content-Type'] = 'application/json';
    request = new rcp.Request(base + path, payload || refresh ? 'POST' : 'GET', headers,
      payload ? JSON.stringify(payload) : refresh ? '{}' : undefined);
    if (payload) payload.pair_code = '';

    session = rcp.createSession({
      requestConfiguration: {
        transfer: {
          autoRedirect: false,
          timeout: { connectMs: refresh ? 4000 : 6000, transferMs: refresh ? 8000 : 10000 }
        }
      }
    });
    const response = await session.fetch(request);
    const receivedAtMs = Date.now();
    status = response.statusCode;
    if (status >= 300 && status < 400) throw new RelayClientError('redirect');
    if (status === 401 || status === 403) throw new RelayClientError('auth');
    if (status !== (payload ? 201 : 200)) throw new RelayClientError('http', status);
    const json = response.toString();
    const parsed = json === null ? null : parse(json, receivedAtMs);
    if (!parsed) throw new RelayClientError('schema');
    return parsed;
  } catch (error) {
    if (error instanceof RelayClientError) {
      category = error.category;
      throw error;
    }
    category = 'network';
    throw new RelayClientError(category);
  } finally {
    if (payload) payload.pair_code = '';
    try {
      session?.close();
    } catch (_) {
      if (category === 'ok') category = 'network';
    }
    if (request) {
      request.content = undefined;
      request.headers = undefined;
    }
    hilog.info(0x0000, 'SubPulseRelay', '%{public}s status=%{public}d category=%{public}s', operation, status, category);
  }
}

export function relayHealth(origin: string): Promise<RelayHealth> {
  return requestRelay(origin, '/health', 'health', parseRelayHealth);
}

export function relayRedeem(origin: string, pairCode: string, installationId: string): Promise<RelayRedeem> {
  return requestRelay(origin, '/v1/pair/redeem', 'redeem', parseRelayRedeem, '', {
    scope: 'usage:read', device_label: 'SubPulse HarmonyOS', installation_id: installationId, pair_code: pairCode
  });
}

export function relayMe(origin: string, token: string): Promise<RelayMe> {
  return requestRelay(origin, '/v1/me', 'me', parseRelayMe, token);
}

export function relayWeekly(origin: string, token: string): Promise<RelayWeekly> {
  return requestRelay(origin, '/v1/usage/weekly', 'weekly', parseRelayWeekly, token);
}

export async function relayUsageWindow(context: common.UIAbilityContext, state: RelayConnectionState,
  days: RelayUsageDays, displayZone: string): Promise<RelayWeekly> {
  if (STORE_OFFLINE) throw new RelayClientError('network');
  if (state.state !== 'paired') throw new RelayClientError('auth');
  const credential = readRelayTokenSync(context);
  if (!credential || credential.connectionId !== state.connectionId) throw new RelayClientError('auth');
  const now = Date.now() + (state.weeklyCache?.clockOffsetMs ?? 0);
  const offset = offsetMinutesAt(now, displayZone);
  const path = `/v1/usage/weekly?days=${days}&tz_offset_minutes=${offset}`;
  const requestOffsetWindow = (): Promise<RelayWeekly> =>
    requestRelay(state.origin, path, 'usage-window', parseRelayWeekly, credential.token);
  let snapshot: RelayWeekly;
  if (/^[+-]/.test(displayZone)) {
    snapshot = await requestOffsetWindow();
  } else {
    try {
      snapshot = await requestRelay(state.origin, `${path}&tz=${encodeURIComponent(displayZone)}`, 'usage-window',
        (json, receivedAtMs) => parseRelayWeekly(json, receivedAtMs, displayZone), credential.token);
    } catch (error) {
      // Older Relay versions reject unknown parameters with 400.
      if (!(error instanceof RelayClientError) || error.httpStatus !== 400) throw (error as Error);
      snapshot = await requestOffsetWindow();
    }
  }
  if (snapshot.days !== days) throw new RelayClientError('schema');
  return snapshot;
}

export function relayTriggerRefresh(origin: string, token: string): Promise<RelayRefreshResult> {
  return requestRelay(origin, '/v1/usage/refresh', 'refresh', parseRelayRefresh, token, undefined, true);
}

export function relayCoverage(origin: string, token: string): Promise<RelayCoverage> {
  return requestRelay(origin, '/v1/usage/coverage', 'coverage', parseRelayCoverage, token);
}
