import { createHash, randomBytes } from 'node:crypto';

export class Fault extends Error {
  status: number;
  constructor(status: number, code: string) { super(code); this.status = status; }
}
export function fail(status: number, code: string): never { throw new Fault(status, code); }
export const bad = (): never => fail(400, 'invalid_request');
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const tolerance = 300_000;
export const iso = (time: number) => new Date(time).toISOString().replace(/Z$/, '000000Z');
export function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad();
  return input as Record<string, unknown>;
}
export function keys(input: Record<string, unknown>, allowed: readonly string[]) {
  if (Object.keys(input).some(key => !allowed.includes(key))) bad();
}
export function text(input: unknown, max = 120): string {
  if (typeof input !== 'string' || !input.length || input.length > max || /[\p{Cc}\p{Cf}]/u.test(input)) return bad();
  return input;
}
export function id(input: unknown): string {
  const value = text(input, 128);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(value)) return bad();
  return value;
}
export function hash(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) return bad();
  return input;
}
export function whole(input: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 0 || input > maximum) return bad();
  return input;
}
export function decimal(input: unknown): string {
  if (typeof input !== 'string' || !/^(0|[1-9][0-9]{0,39})$/.test(input)) return bad();
  return input;
}
export function instant(input: unknown): string {
  const raw = text(input, 40);
  const match = /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(raw);
  if (!match || !Number.isFinite(Date.parse(raw)) || !Number.isFinite(Date.parse(`${match[1]}Z`)) ||
      !new Date(`${match[1]}Z`).toISOString().startsWith(`${match[1]}.`)) return bad();
  const utc = new Date(Date.parse(raw)).toISOString();
  if (utc.length !== 24) return bad();
  return `${utc.slice(0, 19)}.${(match[2] ?? '').padEnd(9, '0')}Z`;
}
export function canonical(input: unknown): string {
  if (Array.isArray(input)) return `[${input.map(canonical).join(',')}]`;
  if (input !== null && typeof input === 'object') {
    const obj = record(input);
    return `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(',')}}`;
  }
  return JSON.stringify(input);
}
export const payloadHash = (input: unknown) => digest(canonical(input));
export const meters = ['input_uncached', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'output_tokens',
  'reasoning_tokens', 'request_count', 'attempt_count'] as const;
export type Meter = typeof meters[number];
export type Tombstone = { event_id: string; source_seq: string; op: 'delete' };
export type Upsert = Omit<Tombstone, 'op'> & Record<Meter, string> & {
  op: 'upsert'; occurred_at_utc: string; provider: string; account_ref: string | null; service_kind: string;
  asked_model: string | null; served_model: string | null; served_tier: string | null;
  cost_micro_usd: string | null; pricing_status: 'priced' | 'unpriced' | 'upstream_reported';
  adapter_version: string; meter_schema: string; pricing_version: string | null; priced_at_utc: string | null;
};
export type UsageEvent = Upsert | Tombstone;
const nullable = <Result>(input: unknown, parser: (value: unknown) => Result) => input === null ? null : parser(input);
const ccSwitchVersion = 'cc-switch-v1';
const ccSwitchProviders = new Map([
  ['codex', 'openai'], ['kimi-code', 'moonshot'], ['agy', 'google'],
  ['opencode', 'opencode'], ['dsh', 'dsh'], ['zcode', 'zcode'],
]);
function parseEvent(input: unknown): UsageEvent {
  const raw = record(input);
  const event_id = id(raw.event_id);
  const source_seq = decimal(raw.source_seq);
  if (raw.op === 'delete') {
    keys(raw, ['event_id', 'source_seq', 'op']);
    return { event_id, source_seq, op: 'delete' };
  }
  if (raw.op !== 'upsert') return bad();
  keys(raw, ['event_id', 'source_seq', 'op', ...meters, 'occurred_at_utc', 'provider', 'account_ref', 'service_kind',
    'asked_model', 'served_model', 'served_tier', 'cost_micro_usd', 'pricing_status', 'adapter_version', 'meter_schema', 'pricing_version', 'priced_at_utc']);
  const pricing_status = raw.pricing_status;
  if (pricing_status !== 'unpriced' && pricing_status !== 'priced' && pricing_status !== 'upstream_reported') return bad();
  const cost_micro_usd = nullable(raw.cost_micro_usd, decimal);
  const pricing_version = nullable(raw.pricing_version, id);
  const priced_at_utc = nullable(raw.priced_at_utc, instant);
  if (pricing_status === 'unpriced' ? cost_micro_usd !== null || pricing_version !== null || priced_at_utc !== null :
      cost_micro_usd === null || pricing_version === null || priced_at_utc === null) return bad();
  const amounts = Object.fromEntries(meters.map(key => [key, decimal(raw[key])])) as Record<Meter, string>;
  if (BigInt(amounts.attempt_count) < BigInt(amounts.request_count)) return bad();
  const event: Upsert = { event_id, source_seq, op: 'upsert', ...amounts, occurred_at_utc: instant(raw.occurred_at_utc),
    provider: id(raw.provider), account_ref: nullable(raw.account_ref, id), service_kind: id(raw.service_kind),
    asked_model: nullable(raw.asked_model, id), served_model: nullable(raw.served_model, id), served_tier: nullable(raw.served_tier, id),
    cost_micro_usd, pricing_status, adapter_version: id(raw.adapter_version), meter_schema: id(raw.meter_schema),
    pricing_version, priced_at_utc };
  if (event.adapter_version === ccSwitchVersion) {
    hash(event.event_id);
    if (ccSwitchProviders.get(event.service_kind) !== event.provider || event.account_ref !== null ||
        event.asked_model !== null || event.served_model === null || event.served_tier !== null ||
        event.meter_schema !== 'split-v1' || event.reasoning_tokens !== '0' || event.cache_write_1h !== '0' ||
        event.request_count !== '1' || event.attempt_count !== '1' || pricing_status === 'priced' ||
        (pricing_status === 'upstream_reported' && (pricing_version !== ccSwitchVersion || priced_at_utc !== event.occurred_at_utc)))
      return bad();
  }
  return event;
}
function parseWeeklyQuota(input: unknown) {
  const raw = record(input);
  keys(raw, ['provider', 'account_ref', 'pool_id', 'window_minutes', 'used_bps', 'resets_at_utc', 'source_as_of_utc']);
  if (raw.window_minutes !== 10080) return bad();
  return { provider: id(raw.provider), account_ref: id(raw.account_ref), pool_id: id(raw.pool_id), window_minutes: raw.window_minutes,
    used_bps: whole(raw.used_bps, 10000), resets_at_utc: instant(raw.resets_at_utc), source_as_of_utc: instant(raw.source_as_of_utc) };
}
export function parseBatch(input: unknown) {
  const raw = record(input);
  keys(raw, ['source_id', 'source_epoch', 'batch_id', 'payload_hash', 'events', 'source_as_of_utc', 'coverage', 'snapshot', 'weekly_quota_snapshots']);
  const { payload_hash, ...payload } = raw;
  if (!Array.isArray(raw.events) || raw.events.length > 100) return bad();
  if (hash(payload_hash) !== payloadHash(payload)) fail(400, 'payload_hash_mismatch');
  const coverage = record(raw.coverage);
  keys(coverage, ['coverage_seq', 'coverage_start_utc', 'coverage_end_utc', 'known_gap', 'caught_up']);
  const start = nullable(coverage.coverage_start_utc, instant);
  const end = nullable(coverage.coverage_end_utc, instant);
  if ((start !== null && (end === null || start > end)) || typeof coverage.known_gap !== 'boolean' || typeof coverage.caught_up !== 'boolean') return bad();
  const source_as_of_utc = instant(raw.source_as_of_utc);
  if (end !== null && end > source_as_of_utc) return bad();
  const quotas = raw.weekly_quota_snapshots === undefined ? [] : raw.weekly_quota_snapshots;
  if (!Array.isArray(quotas) || quotas.length > 100) return bad();
  let snapshot: { page_no: number; final: boolean } | null = null;
  if (raw.snapshot !== undefined) {
    const part = record(raw.snapshot);
    keys(part, ['page_no', 'final']);
    if (typeof part.final !== 'boolean' || part.final !== coverage.caught_up) return bad();
    snapshot = { page_no: whole(part.page_no), final: part.final };
  }
  return { source_id: id(raw.source_id), source_epoch: whole(raw.source_epoch), batch_id: id(raw.batch_id),
    payload_hash: hash(payload_hash), source_as_of_utc, events: raw.events.map(parseEvent), snapshot,
    ...(raw.weekly_quota_snapshots !== undefined ? { weekly_quota_snapshots: quotas.map(parseWeeklyQuota) } : {}),
    coverage: { coverage_seq: decimal(coverage.coverage_seq), coverage_start_utc: start, coverage_end_utc: end,
      known_gap: coverage.known_gap, caught_up: coverage.caught_up } };
}
export type Batch = ReturnType<typeof parseBatch>;
