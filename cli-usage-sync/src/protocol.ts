import { canonical, ccSwitchVersion, CollectorError, exactKeys, fail, instant, isCcSwitchService, isDecimal, isHash, isModelRef,
  isServiceKind, isSource, isUuid, meters,
  object, providers, sha256 } from './usage.ts';
import type { Upsert } from './usage.ts';

export const maxEvents = 100;
export const codexWeeklyPool = { provider: 'codex', account_ref: 'codex-unidentified', pool_id: 'codex', window_minutes: 10080 } as const;
export type WeeklyQuotaSnapshot = {
  provider: string; account_ref: string; pool_id: string; window_minutes: 10080;
  used_bps: number; resets_at_utc: string; source_as_of_utc: string;
};
const isInstant = (value: unknown) => typeof value === 'string' && instant(value) === value;
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const isSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function origin(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return fail('invalid_relay_origin'); }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash || value.trim() !== value ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))))
    return fail('invalid_relay_origin');
  return url.origin;
}

export type Coverage = { coverage_seq: string; coverage_start_utc: string | null; coverage_end_utc: string | null;
  known_gap: boolean; caught_up: boolean };
export type Payload = { source_id: string; source_epoch: number; batch_id: string; source_as_of_utc: string;
  events: Upsert[]; coverage: Coverage; weekly_quota_snapshots?: WeeklyQuotaSnapshot[]; snapshot?: { page_no: number; final: boolean } };
export type Batch = Payload & { payload_hash: string };
export const seal = (payload: Payload): Batch => ({ ...payload, payload_hash: sha256(canonical(payload)) });

function safeEvent(value: unknown) {
  const row = object(value);
  if (!row || !exactKeys(row, ['event_id', 'source_seq', 'op', ...meters, 'occurred_at_utc', 'provider', 'account_ref',
    'service_kind', 'asked_model', 'served_model', 'served_tier', 'cost_micro_usd', 'pricing_status',
    'adapter_version', 'meter_schema', 'pricing_version', 'priced_at_utc'])) return false;
  if (!isHash(row.event_id) || !isDecimal(row.source_seq) || row.op !== 'upsert' || !isInstant(row.occurred_at_utc) ||
      !isServiceKind(row.service_kind) || row.provider !== providers[row.service_kind] || row.account_ref !== null ||
      row.asked_model !== null || !isModelRef(row.served_model) || row.served_tier !== null ||
      row.meter_schema !== 'split-v1' || !meters.every(key => isDecimal(row[key]))) return false;
  const ccSwitch = row.adapter_version === ccSwitchVersion;
  if (ccSwitch) {
    if (!isCcSwitchService(row.service_kind) || row.served_model === null || row.reasoning_tokens !== '0' ||
        row.cache_write_1h !== '0' || row.request_count !== '1' || row.attempt_count !== '1') return false;
  } else if (row.adapter_version !== 'cli-usage-v1' || !isSource(row.service_kind)) return false;
  if (row.pricing_status === 'unpriced')
    return row.cost_micro_usd === null && row.pricing_version === null && row.priced_at_utc === null;
  if (ccSwitch) return row.pricing_status === 'upstream_reported' && isDecimal(row.cost_micro_usd) &&
    row.pricing_version === ccSwitchVersion && row.priced_at_utc === row.occurred_at_utc;
  return row.pricing_status === 'priced' && isDecimal(row.cost_micro_usd) && typeof row.pricing_version === 'string' &&
    /^price_[a-f0-9]{64}$/.test(row.pricing_version) && isInstant(row.priced_at_utc);
}

function safeWeeklyQuota(value: unknown) {
  const row = object(value);
  if (!row || !exactKeys(row, [...Object.keys(codexWeeklyPool), 'used_bps', 'resets_at_utc', 'source_as_of_utc'])) return false;
  if (!isId(row.provider) || !isId(row.account_ref) || !isId(row.pool_id)) return false;
  if (/(?:claude|anthropic)/i.test(`${row.provider}:${row.account_ref}:${row.pool_id}`)) return false;
  return row.window_minutes === 10080 &&
    whole(row.used_bps) && row.used_bps <= 10000 && isInstant(row.resets_at_utc) && isInstant(row.source_as_of_utc);
}

export function assertSafeBatch(value: unknown, source: string): asserts value is Batch {
  const row = object(value);
  if (!row || !exactKeys(row, ['source_id', 'source_epoch', 'batch_id', 'source_as_of_utc', 'coverage', 'events', 'payload_hash',
    ...(Object.hasOwn(row, 'snapshot') ? ['snapshot'] : []),
    ...(Object.hasOwn(row, 'weekly_quota_snapshots') ? ['weekly_quota_snapshots'] : [])]) ||
      row.source_id !== source || !isId(row.source_id) || !whole(row.source_epoch) || row.source_epoch === 0 ||
      !isUuid(row.batch_id) || !isInstant(row.source_as_of_utc) || !isHash(row.payload_hash) ||
      !Array.isArray(row.events) || row.events.length > maxEvents || !row.events.every(safeEvent)) return fail('unsafe_batch');
  if (Object.hasOwn(row, 'weekly_quota_snapshots') &&
      (!Array.isArray(row.weekly_quota_snapshots) || row.weekly_quota_snapshots.length > 100 ||
        !row.weekly_quota_snapshots.every(safeWeeklyQuota))) return fail('unsafe_batch');
  const coverage = object(row.coverage);
  if (!coverage || !exactKeys(coverage, ['coverage_seq', 'coverage_start_utc', 'coverage_end_utc', 'known_gap', 'caught_up']) ||
      !isDecimal(coverage.coverage_seq) || (coverage.coverage_start_utc !== null && !isInstant(coverage.coverage_start_utc)) ||
      (coverage.coverage_end_utc !== null && !isInstant(coverage.coverage_end_utc)) || typeof coverage.known_gap !== 'boolean' ||
      typeof coverage.caught_up !== 'boolean') return fail('unsafe_batch');
  if (Object.hasOwn(row, 'snapshot')) {
    const part = object(row.snapshot);
    if (!part || !exactKeys(part, ['page_no', 'final']) || !whole(part.page_no) || part.final !== coverage.caught_up)
      return fail('unsafe_batch');
  }
  const { payload_hash, ...payload } = row;
  if (sha256(canonical(payload)) !== payload_hash) return fail('unsafe_batch');
}

const errorCodes = new Set(['invalid_credential', 'insufficient_scope', 'invalid_pair_code', 'pair_scope_mismatch', 'source_has_writer',
  'credential_already_registered', 'stale_epoch', 'stale_rebuild', 'active_epoch_changed', 'rebuild_in_progress',
  'event_version_conflict', 'batch_hash_conflict', 'invalid_epoch_write', 'snapshot_page_out_of_order', 'coverage_version_conflict']);
type Endpoint = '/health' | '/v1/me' | '/v1/pair/redeem' | '/v1/usage/rebuilds' | '/v1/usage/batches' |
  '/v1/usage/refresh-wait' | '/v1/usage/refresh-complete';

type Reply = { data: Record<string, unknown>; clock: { offset_ms: number; rtt_ms: number; suspect: boolean } };
function request(base: string, path: '/v1/usage/refresh-wait', token: string, body: undefined, signal: AbortSignal): Promise<Reply | null>;
function request(base: string, path: Exclude<Endpoint, '/v1/usage/refresh-wait'>, token?: string, body?: object, signal?: AbortSignal): Promise<Reply>;
async function request(base: string, path: Endpoint, token?: string, body?: object, signal?: AbortSignal): Promise<Reply | null> {
  const started = Date.now(), monotonic = performance.now();
  let response: Response, data: Record<string, unknown> | undefined;
  try {
    response = await fetch(`${origin(base)}${path}`, {
      redirect: 'error', signal: signal ?? AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    if (path === '/v1/usage/refresh-wait' && response.status === 204) return null;
    if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      await response.body?.cancel();
      return fail('invalid_relay_response');
    }
    const reader = response.body?.getReader();
    if (!reader) return fail('invalid_relay_response');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 256 * 1024) {
        await reader.cancel();
        return fail('invalid_relay_response');
      }
      chunks.push(part.value);
    }
    try { data = object(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
    catch { return fail('invalid_relay_response'); }
  } catch (error) {
    if (error instanceof CollectorError) throw error;
    return fail('relay_transport_failed');
  }
  if (!data) return fail('invalid_relay_response');
  if (!response.ok) {
    const code = typeof data.error === 'string' && errorCodes.has(data.error) ? data.error : 'relay_rejected';
    throw new CollectorError(code, response.status);
  }
  if ((path === '/v1/usage/refresh-wait' || path === '/v1/usage/refresh-complete') && response.status !== 200)
    return fail('invalid_relay_response');
  const serverTime = instant(data.server_time_utc);
  if (!serverTime) return fail('invalid_relay_response');
  const elapsed = performance.now() - monotonic;
  const offset = Math.round(Date.parse(serverTime) - started - elapsed / 2);
  return { data, clock: { offset_ms: offset, rtt_ms: Math.ceil(elapsed), suspect: Math.abs(offset) - elapsed / 2 > 300_000 } };
}

export async function health(base: string) {
  const { data, clock } = await request(base, '/health');
  if (data.ok !== true || data.protocol !== 'subpulse-v2' || !whole(data.schema_version) || data.schema_version === 0)
    return fail('relay_protocol_mismatch');
  return clock;
}

export function epoch(value: unknown) {
  if (value === null) return null;
  if (!whole(value) || !value) return fail('invalid_relay_epoch');
  return value;
}

export type Connection = { relay: string; token: string; installation_id: string };
export async function who(local: Connection) {
  const { data, clock } = await request(local.relay, '/v1/me', local.token);
  if (data.scope !== 'usage:write:self' || data.installation_id !== local.installation_id || !isId(data.allowed_source_id) ||
      !isId(data.principal_id) || !isId(data.workspace_id) || !isInstant(data.expires_at_utc) || data.revoked_at_utc !== null)
    return fail('credential_binding_mismatch');
  return { source_id: data.allowed_source_id, principal_id: data.principal_id, workspace_id: data.workspace_id,
    active_epoch: epoch(data.active_epoch), staging_epoch: epoch(data.staging_epoch), expires_at_utc: data.expires_at_utc, clock };
}

export async function redeem(local: Connection, code: string, label: string) {
  await request(local.relay, '/v1/pair/redeem', undefined, { pair_code: code, scope: 'usage:write:self',
    device_label: label, installation_id: local.installation_id, token_hash: sha256(local.token) });
}

export async function beginSnapshot(local: Connection, source: string, rebuildId: string, expectedActiveEpoch: number | null) {
  const { data } = await request(local.relay, '/v1/usage/rebuilds', local.token,
    { source_id: source, expected_active_epoch: expectedActiveEpoch, rebuild_id: rebuildId, replace_staging: false });
  return epoch(data.source_epoch) ?? fail('invalid_relay_epoch');
}

export async function upload(local: Connection, source: string, value: unknown) {
  assertSafeBatch(value, source);
  const { data } = await request(local.relay, '/v1/usage/batches', local.token, value);
  if (data.committed !== true || data.source_id !== source || data.source_epoch !== value.source_epoch ||
      data.batch_id !== value.batch_id || data.payload_hash !== value.payload_hash ||
      data.activated !== (value.snapshot?.final ?? false)) return fail('invalid_commit_receipt');
}

export function isRefreshAuthError(error: unknown): error is CollectorError {
  return error instanceof CollectorError &&
    ((error.status === 401 && error.message === 'invalid_credential') ||
      (error.status === 403 && error.message === 'insufficient_scope'));
}

export async function refreshWait(local: Connection, signal: AbortSignal) {
  const response = await request(local.relay, '/v1/usage/refresh-wait', local.token, undefined,
    AbortSignal.any([signal, AbortSignal.timeout(35_000)]));
  if (!response) return null;
  const { request_id, expires_at_utc, remaining_ttl_ms, server_time_utc } = response.data;
  if (!isUuid(request_id) || !isInstant(expires_at_utc) || !whole(remaining_ttl_ms) || remaining_ttl_ms === 0 ||
      Date.parse(String(expires_at_utc)) <= Date.parse(String(server_time_utc))) return fail('invalid_relay_response');
  return { request_id, expires_at_utc: String(expires_at_utc), remaining_ttl_ms, server_time_utc: String(server_time_utc) };
}

export type RefreshReceipt = { request_id: string; status: 'completed' | 'failed'; error_code?: string };
export async function refreshComplete(local: Connection, receipt: RefreshReceipt, signal: AbortSignal) {
  const { data } = await request(local.relay, '/v1/usage/refresh-complete', local.token, receipt,
    AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
  if (typeof data.acknowledged !== 'boolean' || data.request_id !== receipt.request_id) return fail('invalid_relay_response');
  return data.acknowledged;
}
