import { createHash } from 'node:crypto';

export class SyncError extends Error {
  status: number;
  constructor(code: string, status = 0) { super(code); this.status = status; }
}
export function invalid(code = 'invalid_response'): never { throw new SyncError(code); }
export function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
}
export function string(value: unknown, limit = 128) {
  if (typeof value !== 'string' || !value || value.length > limit || /[\p{Cc}\p{Cf}]/u.test(value)) return invalid();
  return value;
}
export function epoch(value: unknown) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return invalid();
  return value;
}
export function origin(value: unknown) {
  let url: URL;
  try { url = new URL(string(value, 2048)); } catch { return invalid('invalid_origin'); }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) return invalid('invalid_origin');
  return url.origin;
}
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const utc = (time: number) => new Date(time).toISOString();
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const data = obj(value);
    return `{${Object.keys(data).sort().map(key => `${JSON.stringify(key)}:${canonical(data[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
export type ResponseData = { data: Record<string, unknown>; status: number; started: number; elapsed: number };
export async function jsonRequest(base: string, path: string, options: { token?: string; body?: object; reviver?: Reviver } = {}): Promise<ResponseData> {
  const started = Date.now();
  const monotonic = performance.now();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, { redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { Accept: 'application/json', ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      ...(options.body ? { method: 'POST', body: JSON.stringify(options.body) } : {}) });
    const reader = response.body?.getReader();
    if (!reader) return invalid();
    if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
      await reader.cancel();
      return invalid('non_json_response');
    }
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > 8 * 1024 * 1024) { await reader.cancel(); return invalid('response_too_large'); }
      parts.push(result.value);
    }
    let parsed: unknown;
    try {
      const parse = JSON.parse as (json: string, reviver?: Reviver) => unknown;
      parsed = parse(Buffer.concat(parts).toString('utf8'), options.reviver);
    } catch { return invalid(); }
    return { data: obj(parsed), status: response.status, started, elapsed: performance.now() - monotonic };
  } catch (error) {
    if (error instanceof SyncError) throw error;
    return invalid('transport_failed');
  }
}
export async function relay(base: string, path: string, token?: string, body?: object) {
  const response = await jsonRequest(base, path, { token, body });
  if (response.status < 200 || response.status >= 300) {
    const known = ['invalid_credential','invalid_pair_code','pair_scope_mismatch','source_has_writer','credential_already_registered',
      'stale_epoch','stale_rebuild','active_epoch_changed','rebuild_in_progress','event_version_conflict','batch_hash_conflict'];
    const code = known.find(value => value === response.data.error) ?? 'relay_rejected';
    throw new SyncError(code, response.status);
  }
  const serverTime = Date.parse(string(response.data.server_time_utc, 40));
  if (!Number.isFinite(serverTime)) return invalid();
  const midpoint = response.started + response.elapsed / 2;
  const offset = Math.round(serverTime - midpoint);
  return { data: response.data, clock: { server_time_utc: response.data.server_time_utc, rtt_ms: Math.ceil(response.elapsed),
    offset_ms: offset, suspect: Math.abs(offset) - response.elapsed / 2 > 300_000 }, serverTime };
}
export async function health(base: string) {
  const result = await relay(base, '/health');
  if (result.data.ok !== true || result.data.protocol !== 'subpulse-v2' || epoch(result.data.schema_version) === null) return invalid('relay_protocol_mismatch');
  return result.clock;
}
export async function who(base: string, token: string, installation: string) {
  const result = await relay(base, '/v1/me', token);
  if (result.data.scope !== 'usage:write:self' || result.data.installation_id !== installation) return invalid('credential_binding_mismatch');
  return { ...result, source_id: string(result.data.allowed_source_id), principal_id: string(result.data.principal_id),
    workspace_id: string(result.data.workspace_id), active_epoch: epoch(result.data.active_epoch), staging_epoch: epoch(result.data.staging_epoch),
    expires_at_utc: string(result.data.expires_at_utc, 40) };
}
