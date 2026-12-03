import { createHmac } from 'node:crypto';
import { invalid, jsonRequest, obj, string, SyncError } from './protocol.ts';

const integers = new Set(['seq','in','out','cache_read','cache_write','cache_write_1h','reasoning','tries']);
const providers = new Set(['anthropic','openai','openai-codex','codex','claude-code','gemini','google','deepseek','openrouter','ollama','azure','mistral','xai']);
const models = new Set(['gpt-4o','gpt-4o-mini','gpt-5','gpt-5-mini','gpt-5.1','gpt-5.2','gpt-5.4','gpt-5.5',
  'gpt-5-codex','claude-sonnet-4-5','claude-sonnet-4-6','claude-opus-4-5','claude-opus-4-6','gemini-2.5-pro','deepseek-chat','deepseek-reasoner']);
const tiers = new Set(['default','priority','flex','fast','ultrafast','scale','auto']);
const limit = 50;
const optionalString = (value: unknown, maximum = 256) => value === undefined || value === '' ? null : string(value, maximum);
function amount(value: unknown, defaultValue?: string) {
  if (value === undefined && defaultValue !== undefined) return defaultValue;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(value)) return value;
  return invalid('magpie_schema_mismatch');
}
function time(value: unknown) {
  const timestamp = string(value, 40);
  const match = /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(timestamp);
  if (!match || !Number.isFinite(Date.parse(timestamp)) || !Number.isFinite(Date.parse(`${match[1]}Z`)) ||
      !new Date(`${match[1]}Z`).toISOString().startsWith(`${match[1]}.`) || new Date(timestamp).toISOString().length !== 24) return invalid('magpie_schema_mismatch');
  return timestamp;
}
function identity(input: Record<string, unknown>) {
  const id = string(input.id, 128);
  if (!/^u_[a-f0-9]{20}$/.test(id)) return invalid('magpie_schema_mismatch');
  return { event_id: id, source_seq: amount(input.seq) };
}
function row(input: unknown) {
  const raw = obj(input);
  const stamp = time(raw.t);
  const event = identity(raw);
  if (typeof raw.provider !== 'string' || typeof raw.model !== 'string' ||
      (raw.handed_on !== undefined && typeof raw.handed_on !== 'boolean')) return invalid('magpie_schema_mismatch');
  const inTokens = amount(raw.in), out = amount(raw.out);
  const cacheWrite = BigInt(amount(raw.cache_write, '0')), cacheHour = BigInt(amount(raw.cache_write_1h, '0'));
  if (cacheHour > cacheWrite) return invalid('magpie_schema_mismatch');
  const tries = BigInt(amount(raw.tries, '1'));
  const provider = optionalString(raw.provider), account = optionalString(raw.providerAccount, 512);
  const req = optionalString(raw.req), served = optionalString(raw.served), tier = optionalString(raw.tier_served);
  return { ...event, stamp, provider, account, req, served, tier,
    mirror: optionalString(raw.computer) !== null || provider === 'remote-magpie' || Boolean(provider?.startsWith('remote-magpie-')),
    input_uncached: inTokens, cache_read: amount(raw.cache_read, '0'), cache_write_5m: (cacheWrite - cacheHour).toString(),
    cache_write_1h: cacheHour.toString(), output_tokens: out, reasoning_tokens: amount(raw.reasoning, '0'),
    request_count: raw.handed_on ? '0' : '1', attempt_count: (tries || 1n).toString() };
}
export async function page(base: string, cursor: string, preflight = false) {
  const params = new URLSearchParams({ cursor, limit: String(preflight ? 1 : limit) });
  const response = await jsonRequest(base, `/v1/magpie/usage/requests?${params}`, { reviver: (key, value, context) =>
    integers.has(key) && typeof value === 'number' && !Number.isSafeInteger(value) && context?.source && /^\d+$/.test(context.source) ?
      context.source : value });
  const data = response.data;
  if (response.status !== 200) {
    const error = data.error && typeof data.error === 'object' ? obj(data.error).code : null;
    if (response.status === 410 && (error === 'cursor_expired' || error === 'cursor_reset')) throw new SyncError('magpie_cursor_reset', 410);
    if (response.status === 400 && (error === 'cursor_filter_changed' || error === 'cursor_invalid')) throw new SyncError('magpie_cursor_scope_changed', 400);
    throw new SyncError('magpie_feed_unavailable', response.status);
  }
  if (!Array.isArray(data.rows) || !Array.isArray(data.deleted) || data.rows.length + data.deleted.length > (preflight ? 1 : limit) ||
      typeof data.has_more !== 'boolean') return invalid('magpie_schema_mismatch');
  const next = string(data.next_cursor, 4096);
  if (next === 'start' || next === 'now' || (next === cursor && (data.has_more || data.rows.length || data.deleted.length))) return invalid('magpie_cursor_not_advancing');
  return { next, more: data.has_more, rows: data.rows.map(row), deleted: data.deleted.map(entry => identity(obj(entry))) };
}
export type Page = Awaited<ReturnType<typeof page>>;
export function project(snapshot: Page, salt: string, mapAccount: (raw: string) => string) {
  const pseudonym = (kind: string, value: string | null, allowed: Set<string>) => value === null ? null : allowed.has(value) ? value :
    `${kind}_${createHmac('sha256', salt).update(`${kind}\0${value}`).digest('hex').slice(0, 32)}`;
  return [...snapshot.rows.map(entry => {
    const { event_id, source_seq, mirror, stamp, provider, account, req, served, tier, ...metrics } = entry;
    if (mirror) return { event_id, source_seq, op: 'delete' };
    const providerRef = pseudonym('provider', provider, providers) ?? 'unknown';
    return { event_id, source_seq, op: 'upsert', ...metrics, occurred_at_utc: stamp,
      provider: providerRef, account_ref: account === null ? null : mapAccount(account),
      service_kind: account === null || provider === null ? 'unknown' : `subscription:${providerRef}`, asked_model: pseudonym('model', req, models),
      served_model: pseudonym('model', served, models), served_tier: pseudonym('tier', tier, tiers),
      adapter_version: 'magpie-cursor-v1', meter_schema: 'magpie-split-v1',
      cost_micro_usd: null, pricing_status: 'unpriced', pricing_version: null, priced_at_utc: null };
  }), ...snapshot.deleted.map(entry => ({ ...entry, op: 'delete' }))];
}
