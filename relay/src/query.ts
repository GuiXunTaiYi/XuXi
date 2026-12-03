import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { requireScope } from './auth.ts';
import type { Principal } from './auth.ts';
import { bad, fail, id, instant, iso, keys, record, text } from './contract.ts';
import type { Upsert } from './contract.ts';
import { transaction } from './db.ts';
import { contribution, empty, publicTotals, sum } from './ledger.ts';
import type { Source, Totals } from './ledger.ts';

const maxRows = 100_000;
const staleMs = 30 * 60_000;
const day = 86_400_000;
const month = 28 * day;
const week = 7 * day;
const dailySyncStaleMs = 48 * 60 * 60_000;
type Range = { from: string; to: string };
export function range(params: URLSearchParams, now: number): Range {
  if ([...params.keys()].some(name => !['from', 'to'].includes(name)) || params.getAll('from').length > 1 || params.getAll('to').length > 1) return bad();
  const before = params.get('from'), after = params.get('to');
  const from = before === null ? iso(now - month) : instant(before);
  const to = after === null ? iso(now) : instant(after);
  if (from >= to) return bad();
  return { from, to };
}
type Binding = { subscription_id: string; account_ref: string; service_kind: string; effective_from_utc: string; effective_to_utc: string | null };
function parseBinding(input: unknown): Binding {
  const raw = record(input);
  keys(raw, ['subscription_id','account_ref','service_kind','effective_from_utc','effective_to_utc']);
  const effective_from_utc = instant(raw.effective_from_utc);
  const effective_to_utc = raw.effective_to_utc === null ? null : instant(raw.effective_to_utc);
  if (effective_to_utc !== null && effective_to_utc <= effective_from_utc) return bad();
  return { subscription_id: id(raw.subscription_id), account_ref: id(raw.account_ref), service_kind: id(raw.service_kind), effective_from_utc, effective_to_utc };
}
const identity = (account: string | null, service: string) => JSON.stringify([account, service]);
const applicable = (binding: Binding, at: string) => binding.effective_from_utc <= at && (binding.effective_to_utc === null || at < binding.effective_to_utc);
function bindings(db: DatabaseSync, workspace: string, interval: Range) {
  const result = new Map<string, Binding[]>();
  const rows = db.prepare(`SELECT subscription_id,account_ref,service_kind,effective_from_utc,effective_to_utc FROM usage_allocations
    WHERE workspace_id=? AND effective_from_utc<? AND (effective_to_utc IS NULL OR effective_to_utc>?)`).iterate(workspace, interval.to, interval.from);
  for (const raw of rows) {
    const binding = raw as Binding;
    const key = identity(binding.account_ref, binding.service_kind);
    const group = result.get(key) ?? [];
    group.push(binding);
    result.set(key, group);
  }
  return result;
}
function attribution(choices: Binding[], at: string) {
  const options = choices.filter(binding => applicable(binding, at));
  return { status: options.length === 0 ? 'unassigned' : options.length === 1 ? 'assigned' : 'ambiguous',
    subscription_id: options.length === 1 ? options[0]?.subscription_id ?? null : null };
}
function* entries(db: DatabaseSync, workspace: string, interval: Range) {
  const events = db.prepare(`SELECT e.source_id,e.event_json,e.clock_status FROM sources s JOIN usage_events e
    ON s.source_id=e.source_id AND s.active_epoch=e.source_epoch
    WHERE s.workspace_id=? AND e.op='upsert' AND e.occurred_at_utc>=? AND e.occurred_at_utc<? LIMIT ?`)
    .iterate(workspace, interval.from, interval.to, maxRows + 1);
  let visited = 0;
  for (const row of events) {
    if (++visited > maxRows) return fail(413, 'narrow_usage_range');
    yield { source_id: String(row.source_id), suspect: row.clock_status === 'suspect_clock', event: JSON.parse(String(row.event_json)) as Upsert };
  }
}
function sourceView(source: Source, now: number, interval: Range, scoped: { totals: Totals; pending: bigint; suspect: bigint }, freshness: number) {
  const flags: string[] = [];
  if (!source.last_success_at_utc || now - Date.parse(source.last_success_at_utc) > freshness) flags.push('sync_stalled');
  if (source.coverage_status === 'known_gap' || source.sync_issue || source.staging_epoch !== null || scoped.suspect > 0n) flags.push('known_gap');
  if (!source.coverage_start_utc || !source.coverage_end_utc || source.coverage_start_utc > interval.from || source.coverage_end_utc < interval.to)
    flags.push('partial_coverage');
  if (scoped.pending > 0n) flags.push('unassigned_usage');
  if (scoped.totals.unpriced_count !== '0') flags.push('unpriced_usage');
  if (scoped.totals.event_count === '0' && !flags.length) flags.push('observed_zero');
  return { source_id: source.source_id, device_label: source.device_label, active_epoch: source.active_epoch, rebuilding: source.staging_epoch !== null,
    coverage_status: flags[0] ?? 'observed_usage', coverage_flags: flags, last_success_at_utc: source.last_success_at_utc,
    last_attempt_at_utc: source.last_attempt_at_utc, coverage_start_utc: source.coverage_start_utc, coverage_end_utc: source.coverage_end_utc,
    sync_issue: source.sync_issue, suspect_clock_count: scoped.suspect.toString(), totals: publicTotals(scoped.totals) };
}
type ModelTotals = { provider: string; model: string | null; totals: Totals; tokens: bigint };
type DailyTotals = { date: string; totals: Totals; tokens: bigint };
type WeeklyBreakdown = {
  models: Map<string, ModelTotals>;
  sourceTokens: Map<string, bigint>;
  tokens: bigint;
  days: Map<number, DailyTotals>;
  localDayAt: (at: number) => number;
};
const codingServices = new Set(['claude-cage', 'claude-code', 'codex', 'kimi-code', 'agy', 'opencode', 'dsh', 'zcode']);

function readUsage(db: DatabaseSync, workspace: string, interval: Range, now: number, weekly?: WeeklyBreakdown) {
  const totals = empty();
  const options = bindings(db, workspace, interval);
  const pending = new Map<string, { account_ref: string | null; service_kind: string; status: string; totals: Totals }>();
  const allocated = new Map<string, Totals>();
  const scopes = new Map<string, { totals: Totals; pending: bigint }>();
  for (const { source_id, event, suspect } of entries(db, workspace, interval)) {
    const scoped = scopes.get(source_id) ?? { totals: empty(), pending: 0n };
    scopes.set(source_id, scoped);
    if (suspect) continue;
    const daily = weekly?.days.size ? weekly.days.get(weekly.localDayAt(Date.parse(event.occurred_at_utc))) : undefined;
    // A backward transition across midnight can briefly revisit a different local date.
    if (weekly?.days.size && !daily) continue;
    const one = contribution(event);
    sum(totals, one);
    sum(scoped.totals, one);
    if (weekly) {
      const inputAndOutput = [event.input_uncached, event.cache_read, event.cache_write_5m, event.cache_write_1h, event.output_tokens]
        .reduce((total, amount) => total + BigInt(amount), 0n);
      // The CLI split schema reports reasoning separately from visible output.
      const tokens = inputAndOutput + (event.meter_schema === 'split-v1' ? BigInt(event.reasoning_tokens) : 0n);
      const provider = codingServices.has(event.service_kind) ? event.service_kind : event.provider;
      const model = event.served_model ?? event.asked_model;
      const group = JSON.stringify([provider, model]);
      const result = weekly.models.get(group) ?? { provider, model, totals: empty(), tokens: 0n };
      sum(result.totals, one);
      result.tokens += tokens;
      weekly.models.set(group, result);
      weekly.tokens += tokens;
      weekly.sourceTokens.set(source_id, (weekly.sourceTokens.get(source_id) ?? 0n) + tokens);
      if (daily) {
        sum(daily.totals, one);
        daily.tokens += tokens;
      }
    }
    const key = identity(event.account_ref, event.service_kind);
    const match = attribution(options.get(key) ?? [], event.occurred_at_utc);
    if (match.subscription_id) {
      const result = allocated.get(match.subscription_id) ?? empty();
      sum(result, one);
      allocated.set(match.subscription_id, result);
    } else {
      scoped.pending++;
      const group = `${key}:${match.status}`;
      const result = pending.get(group) ?? { account_ref: event.account_ref, service_kind: event.service_kind, status: match.status, totals: empty() };
      sum(result.totals, one);
      pending.set(group, result);
    }
  }
  const suspectCount = db.prepare(`SELECT count(*) AS count FROM usage_events WHERE source_id=? AND source_epoch=? AND clock_status='suspect_clock'`);
  suspectCount.setReadBigInts(true);
  const sources = (db.prepare('SELECT * FROM sources WHERE workspace_id=? ORDER BY source_id').all(workspace) as Source[])
    .map(source => sourceView(source, now, interval, { ...(scopes.get(source.source_id) ?? { totals: empty(), pending: 0n }),
      suspect: suspectCount.get(source.source_id, source.active_epoch)?.count as bigint }, weekly ? dailySyncStaleMs : staleMs));
  return { ...interval, totals: publicTotals(totals), possible_duplicate: sources.filter(source => source.totals.event_count !== '0').length > 1,
    sources, unassigned: [...pending.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([, group]) => ({ ...group, totals: publicTotals(group.totals) })),
    allocated: [...allocated.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([subscription_id, total]) => ({ subscription_id, totals: publicTotals(total) })) };
}

export function usage(db: DatabaseSync, principal: Principal, interval: Range, now: number) {
  requireScope(principal, 'usage:read');
  return transaction(db, () => readUsage(db, principal.workspace_id, interval, now), true);
}

function weeklyTotals(totals: ReturnType<typeof publicTotals>, tokens: bigint) {
  return { ...totals, total_tokens: tokens.toString(),
    cost_micro_usd: totals.unpriced_count === '0' ? totals.known_cost_micro_usd : null };
}

function localDay(at: number, offsetMs: number): number {
  return Math.floor((at + offsetMs) / day) * day;
}

function zoneWallTime(zone: string): (at: number) => number {
  const timeZone = text(zone, 100);
  // Intl also accepts numeric UTC offsets, which have their own query parameter.
  if (/^[+-]/.test(timeZone)) return bad();
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, calendar: 'iso8601', era: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch {
    return bad();
  }
  return at => {
    const parts = Object.fromEntries(formatter.formatToParts(at).map(({ type, value }) => [type, value]));
    const year = parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year);
    const wall = new Date(0);
    wall.setUTCFullYear(year, Number(parts.month) - 1, Number(parts.day));
    wall.setUTCHours(Number(parts.hour), Number(parts.minute), Number(parts.second));
    return wall.getTime();
  };
}

function zonedDayStart(midnight: number, wallTime: (at: number) => number) {
  // Sample both sides of the local date to find the offsets that can apply at midnight.
  const candidates = [...new Set([-day, 0, day].map(delta => {
    const at = midnight + delta;
    return midnight - (wallTime(at) - at);
  }))];
  const exact = candidates.filter(at => wallTime(at) === midnight);
  if (exact.length) return { start: Math.min(...exact), irregular: exact.length > 1 };

  // If midnight was skipped, find the first instant after the gap, including skipped dates.
  let before = Math.min(...candidates);
  let after = Math.max(...candidates);
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (wallTime(middle) < midnight) before = middle;
    else after = middle;
  }
  return { start: after, irregular: true };
}

function zonedWindow(firstLocalDay: number, days: number, wallTime: (at: number) => number) {
  // Each UTC boundary also serves as the exclusive end of the prior day.
  const boundaries = Array.from({ length: days + 1 }, (_, i) => zonedDayStart(firstLocalDay + i * day, wallTime));
  const from = boundaries[0]!.start;
  const irregular = boundaries.some(boundary => boundary.irregular);
  const localDayAt = (at: number) => {
    // Some transitions cross midnight twice or skip it entirely. Use the actual date there.
    if (irregular) return localDay(wallTime(at), 0);
    const index = boundaries.findLastIndex(boundary => boundary.start <= at);
    return firstLocalDay + index * day;
  };
  return { from, localDayAt };
}

export function weekly(db: DatabaseSync, principal: Principal, params: URLSearchParams, now: number) {
  requireScope(principal, 'usage:read');
  if ([...params.keys()].some(key => !['days', 'as_of', 'tz', 'tz_offset_minutes'].includes(key) ||
      params.getAll(key).length > 1)) return bad();
  const requestedDays = params.get('days') ?? '7';
  if (requestedDays !== '1' && requestedDays !== '7' && requestedDays !== '30') return bad();
  const days = Number(requestedDays);
  const rawOffset = params.get('tz_offset_minutes');
  const offset = Number(rawOffset ?? '0');
  if (rawOffset !== null && (!/^-?\d+$/.test(rawOffset) || offset < -720 || offset > 840)) return bad();
  const offsetMs = offset * 60_000;
  const zone = params.get('tz');
  // A valid fixed offset may accompany the IANA zone for older servers; the zone takes precedence.
  const wallTime = zone === null ? undefined : zoneWallTime(zone);
  // Keep the original time range and response shape for clients with strict schema validation.
  const legacy = days === 7 && rawOffset === null && zone === null;
  const to = instant(params.get('as_of') ?? iso(now));
  const endMs = Date.parse(to);
  const lastLocalDay = wallTime ? localDay(wallTime(endMs), 0) : localDay(endMs, offsetMs);
  const firstLocalDay = lastLocalDay - (days - 1) * day;
  const zoned = wallTime && zonedWindow(firstLocalDay, days, wallTime);
  const localDayAt = zoned?.localDayAt ?? ((at: number) => localDay(at, offsetMs));
  const startMs = legacy ? endMs - week : zoned?.from ?? firstLocalDay - offsetMs;
  const start = new Date(startMs).toISOString();
  const lastDate = new Date(lastLocalDay).toISOString();
  if (start.length !== 24 || (!legacy && (lastDate.length !== 24 ||
      new Date(firstLocalDay).toISOString().length !== 24))) return bad();
  const interval = { from: start.slice(0, 19) + (legacy ? to.slice(19) : '.000000000Z'), to };
  return transaction(db, () => {
    const breakdown: WeeklyBreakdown = { models: new Map(), sourceTokens: new Map(), tokens: 0n, days: new Map(), localDayAt };
    // Step through calendar labels, with membership determined by the event's actual local date.
    if (!legacy) {
      for (let i = 0; i < days; i++) {
        const local = firstLocalDay + i * day;
        breakdown.days.set(local, { date: new Date(local).toISOString().slice(0, 10), totals: empty(), tokens: 0n });
      }
    }
    const { totals, sources, possible_duplicate } = readUsage(db, principal.workspace_id, interval, now, breakdown);
    const current = iso(now), oldest = iso(now - dailySyncStaleMs);
    const snapshots = db.prepare(`SELECT provider,account_ref,pool_id,window_minutes,used_bps,resets_at_utc,
      source_as_of_utc,received_at_utc,last_source_id FROM weekly_quota_snapshots
      WHERE workspace_id=? ORDER BY provider,account_ref,pool_id`).all(principal.workspace_id);
    return { ...interval, days, as_of_utc: to, totals: weeklyTotals(totals, breakdown.tokens), possible_duplicate,
      ...(!legacy ? { daily: [...breakdown.days.values()].map(({ date, totals, tokens }) =>
        ({ date, totals: weeklyTotals(publicTotals(totals), tokens) })) } : {}),
      by_provider_model: [...breakdown.models.entries()].sort(([left], [right]) => left.localeCompare(right))
        .map(([, { provider, model, totals, tokens }]) => ({ provider, model, totals: weeklyTotals(publicTotals(totals), tokens) })),
      sources: sources.map(source => ({ ...source, totals: weeklyTotals(source.totals, breakdown.sourceTokens.get(source.source_id) ?? 0n) })),
      weekly_quota_snapshots: snapshots.map(row => ({ ...row, stale: String(row.resets_at_utc) <= current ||
        String(row.source_as_of_utc) < oldest })) };
  }, true);
}

export function preview(db: DatabaseSync, principal: Principal, input: unknown, now: number) {
  requireScope(principal, 'usage:read');
  const proposed = parseBinding(input);
  const interval = { from: iso(now - month), to: iso(now) };
  return transaction(db, () => {
    const existing = bindings(db, principal.workspace_id, interval).get(identity(proposed.account_ref, proposed.service_kind)) ?? [];
    const after = existing.filter(binding => binding.subscription_id !== proposed.subscription_id || binding.effective_from_utc !== proposed.effective_from_utc).concat(proposed);
    const changes = new Map<string, Totals>();
    for (const { event, suspect } of entries(db, principal.workspace_id, interval)) {
      if (suspect || event.account_ref !== proposed.account_ref || event.service_kind !== proposed.service_kind) continue;
      const before = attribution(existing, event.occurred_at_utc), next = attribution(after, event.occurred_at_utc);
      if (before.status === next.status && before.subscription_id === next.subscription_id) continue;
      const category = `${before.subscription_id ?? before.status}->${next.subscription_id ?? next.status}`;
      const totals = changes.get(category) ?? empty();
      sum(totals, contribution(event));
      changes.set(category, totals);
    }
    return { ...interval, changes: [...changes.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([transition, totals]) => ({ transition, totals: publicTotals(totals) })) };
  }, true);
}
export function claim(db: DatabaseSync, principal: Principal, input: unknown) {
  requireScope(principal, 'pair:admin');
  const binding = parseBinding(input);
  return transaction(db, () => {
    const row = db.prepare(`INSERT INTO usage_allocations VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(workspace_id,subscription_id,account_ref,service_kind,effective_from_utc)
      DO UPDATE SET effective_to_utc=excluded.effective_to_utc RETURNING allocation_id`)
      .get(randomUUID(), principal.workspace_id, binding.subscription_id, binding.account_ref, binding.service_kind,
        binding.effective_from_utc, binding.effective_to_utc);
    return { allocation_id: row?.allocation_id, ...binding };
  });
}
