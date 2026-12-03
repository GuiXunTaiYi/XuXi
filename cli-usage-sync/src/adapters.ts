import { amounts, count, fail, instant, model, object, pseudonym, sha256, utc } from './usage.ts';
import type { Model, Observation } from './usage.ts';
import { codexWeeklyPool } from './protocol.ts';
import type { WeeklyQuotaSnapshot } from './protocol.ts';

function required(value: unknown, max = 512) {
  if (typeof value !== 'string' || !value || value.length > max) return fail('invalid_usage_record');
  return value;
}
const timestamp = (value: unknown) => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    if (value < 253402300800) return utc(value * 1000);
    if (value < 253402300800000) return utc(value);
  }
  return instant(value) ?? fail('invalid_usage_timestamp');
};
const optional = (value: unknown) => count(value, true);

function civilDay(zone: unknown) {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-CA', { timeZone: required(zone, 100), calendar: 'iso8601',
      numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch { return fail('invalid_snapshot_timezone'); }
  return (date: string) => {
    const middle = Date.parse(timestamp(`${date}T00:00:00Z`));
    let lo = middle - 86_400_000, hi = middle + 86_400_000;
    // Find the first instant of the source's civil day, including DST and midnight transitions.
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (format.format(mid) < date) lo = mid + 1;
      else hi = mid;
    }
    if (format.format(lo) !== date) return fail('invalid_snapshot_day');
    return utc(lo);
  };
}

export function cage(value: unknown, salt: string, gap: () => void) {
  const snapshot = object(object(value)?.snapshot);
  if (!snapshot || !Array.isArray(snapshot.days)) return fail('invalid_cage_snapshot');
  const day = civilDay(snapshot.timezone);
  const revision = timestamp(snapshot.updated_at);
  const dates = new Map<string, string>();
  const events: Observation[] = [];
  for (const value of snapshot.days) {
    try {
      const row = object(value) ?? fail('invalid_usage_record');
      const date = required(row.date, 10), name = required(row.model);
      const source = required(row.source), client = required(row.client);
      const at = dates.get(date) ?? day(date);
      dates.set(date, at);
      events.push({ source: 'claude-cage', id: sha256(`claude-cage:${date}:${name}:${source}:${client}`),
        at, revision, model: model(name, salt), amounts: amounts(count(row.input_tokens), optional(row.cache_read_input_tokens),
          optional(row.cache_creation_input_tokens), count(row.output_tokens), 0n, count(row.requests)) });
    } catch { gap(); }
  }
  return { revision, events };
}

export type CodexContext = { model: Model | null; turn: string; total: string | null; last: string | null };
export const blankCodex = (): CodexContext => ({ model: null, turn: '', total: null, last: null });
type Line = { pathHash: string; offset: number; lineNumber: number; salt: string };

export function codexWeeklyQuota(row: Record<string, unknown>): WeeklyQuotaSnapshot | undefined {
  const payload = object(row.payload);
  if (row.type !== 'event_msg' || payload?.type !== 'token_count') return;
  const limits = object(payload.rate_limits);
  if (!limits || (limits.limit_id != null && limits.limit_id !== codexWeeklyPool.pool_id)) return;
  const secondary = object(limits.secondary);
  if (secondary?.window_minutes !== codexWeeklyPool.window_minutes) return;
  const { used_percent, resets_at } = secondary;
  if (typeof used_percent !== 'number' || !Number.isFinite(used_percent) || used_percent < 0 || used_percent > 100) return;
  const resets = typeof resets_at === 'number' && Number.isSafeInteger(resets_at) && resets_at >= 0 &&
    resets_at < 253402300800 ? utc(resets_at * 1000) : instant(resets_at);
  const source_as_of_utc = instant(row.timestamp);
  if (!resets || !source_as_of_utc) return;
  return { ...codexWeeklyPool, used_bps: Math.round(used_percent * 100), resets_at_utc: resets, source_as_of_utc };
}

export function codex(row: Record<string, unknown>, context: CodexContext, line: Line): Observation | undefined {
  const payload = object(row.payload);
  if (!payload) return;
  const isContext = row.type === 'turn_context' || row.type === 'session_meta';
  const isTurnStart = row.type === 'event_msg' && (payload.type === 'task_started' || payload.type === 'turn_started');
  if (isContext || isTurnStart) {
    const next = model(payload.model ?? object(payload.context)?.model ?? row.model, line.salt);
    if (next) context.model = next;
    const explicit = payload.turn_id ?? object(payload.context)?.turn_id ?? row.turn_id;
    const turn = typeof explicit === 'string' && explicit !== '' && explicit.length <= 512 ? explicit :
      row.type !== 'session_meta' ? `line:${line.offset}` : undefined;
    if (turn) {
      const key = pseudonym(line.salt, 'turn', turn);
      if (key !== context.turn) { context.turn = key; context.last = null; }
    }
    return;
  }
  if (row.type !== 'event_msg' || payload.type !== 'token_count') return;
  const info = object(payload.info);
  if (!info || info.last_token_usage == null) return; // Codex also emits quota-only token_count notifications.
  const usage = object(info.last_token_usage) ?? fail('invalid_usage_record');
  const rawTime = required(row.timestamp, 40), at = timestamp(rawTime);
  const rawOrdinal = row.ordinal ?? payload.ordinal ?? line.lineNumber;
  const ordinal = count(rawOrdinal);
  const input = count(usage.input_tokens), read = optional(usage.cached_input_tokens), write = optional(usage.cache_write_input_tokens);
  const output = count(usage.output_tokens), reasoning = optional(usage.reasoning_output_tokens);
  const includesReasoning = info.last_usage_includes_reasoning;
  if (includesReasoning !== undefined && typeof includesReasoning !== 'boolean') return fail('invalid_usage_record');
  // Older rows omit the flag and report reasoning as part of output.
  const visible = includesReasoning === false ? output : output - reasoning;
  if (input < read + write || visible < 0n) return fail('invalid_usage_count');
  const meters = amounts(input - read - write, read, write, visible, reasoning);
  const signature = sha256(JSON.stringify(meters));
  const totalUsage = object(info.total_token_usage);
  // Some rows omit total_tokens but carry the cumulative input/output counters.
  const total = totalUsage?.total_tokens !== undefined ? count(totalUsage.total_tokens) :
    totalUsage?.input_tokens !== undefined && totalUsage.output_tokens !== undefined
      ? count(totalUsage.input_tokens) + count(totalUsage.output_tokens) : null;
  if (total !== null && context.total !== null && total <= BigInt(context.total)) return;
  if (total === null && context.last === signature) return;
  if (total !== null) context.total = String(total);
  context.last = signature;
  if ([input, output, reasoning].every(value => value === 0n)) return;
  return { source: 'codex', id: sha256(`codex:${line.pathHash}:${ordinal}:${rawTime}`),
    at, revision: at, model: context.model, amounts: meters,
    ...(total === null ? { duplicateKey: sha256(`codex-repeat:${line.pathHash}:${context.turn}:${signature}`) } : {}) };
}

function kimiTime(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const milliseconds = value < 1e11 ? value * 1_000 : value;
    if (milliseconds < Date.UTC(10_000, 0, 1)) return utc(milliseconds);
  }
  return timestamp(value);
}

export function kimi(row: Record<string, unknown>, line: Line): Observation | undefined {
  const message = object(row.message);
  const payload = [row, object(row.payload), message, object(message?.payload)].find(value => value && Object.hasOwn(value, 'usage'));
  if (!payload) return;
  const usage = object(payload.usage);
  if (!usage) return;
  const time = payload.time ?? row.time;
  const at = kimiTime(time);
  required(payload.agentId ?? row.agentId);
  required(payload.usageScope ?? row.usageScope);
  const name = required(payload.model ?? row.model);
  return { source: 'kimi-code', id: sha256(`kimi-code:${line.pathHash}:${line.offset}:${String(time)}`),
    at, revision: at, model: model(name, line.salt), amounts: amounts(count(usage.inputOther), optional(usage.inputCacheRead),
      optional(usage.inputCacheCreation), count(usage.output)) };
}

export function claude(row: Record<string, unknown>, line: Line): Observation | undefined {
  const message = object(row.message);
  const usage = object(message?.usage);
  if (!message || !usage) return;
  const name = required(message.model);
  const requestId = row.requestId ?? message.requestId;
  const messageId = message.id;
  if (requestId == null && messageId == null) return fail('invalid_usage_record');
  const identifiers = [requestId, messageId].map(value => value == null ? null : required(value));
  const at = timestamp(row.timestamp);
  return { source: 'claude-code', id: pseudonym(line.salt, 'claude-code', JSON.stringify(identifiers)),
    at, revision: at, model: model(name, line.salt), amounts: amounts(count(usage.input_tokens), optional(usage.cache_read_input_tokens),
      optional(usage.cache_creation_input_tokens), count(usage.output_tokens)) };
}
