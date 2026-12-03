import { isRestrictedDirectOpenUrl, parseCanonicalHttpUrl } from './backup';
import { divRoundHalfUp } from './money';
import { PlanQuotaWindow, QuotaReading, assessQuota, compareQuotaUrgency, isAllowedQuotaWindow } from './quota';
import { localDateInZone } from './timezone';
import { WidgetQuota } from './types';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const RELAY_QUOTA_MAX_AGE_MS = 48 * 3_600_000;

export function normalizeRelayOrigin(raw: string): string | null {
  if (typeof raw !== 'string' || /[\s\p{Cc}\p{Cf}]/u.test(raw)) return null;
  const match = /^(https?):\/\/([^/?#@%\\]+)\/?$/i.exec(raw);
  if (!match) return null;
  if (match[1].toLowerCase() === 'http' && !/^(127\.0\.0\.1|localhost):\d{1,5}$/i.test(match[2])) return null;
  const parsed = parseCanonicalHttpUrl(raw);
  if (!parsed || isRestrictedDirectOpenUrl(parsed.normalized)) return null;
  if (parsed.host.startsWith('[')) {
    if (!validIpv6(parsed.host.slice(1, -1))) return null;
  } else if (parsed.host.length > 253 || parsed.host.split('.').some((part) =>
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return null;
  return parsed.normalized.replace(/\/$/, '');
}

function validIpv6(host: string): boolean {
  const sides = host.split('::');
  if (sides.length > 2) return false;
  const parts = sides.filter((side) => side.length > 0).join(':').split(':');
  if (host === '::') return true;
  let groups = 0;
  for (let i = 0; i < parts.length; i++) {
    if (/^[0-9a-f]{1,4}$/.test(parts[i])) {
      groups++;
    } else {
      const octets = parts[i].split('.');
      if (i !== parts.length - 1 || !host.endsWith(parts[i]) || octets.length !== 4 ||
        !octets.every((octet) => /^(0|[1-9][0-9]{0,2})$/.test(octet) && Number(octet) <= 255)) return false;
      groups += 2;
    }
  }
  return sides.length === 1 ? groups === 8 : groups < 8;
}

export interface RelayHealth {
  ok: boolean;
  protocol: 'subpulse-v2';
  schema_version: number;
  artifact_digest?: string;
  server_time_utc: string;
}

interface RelayIdentity {
  principal_id: string;
  workspace_id: string;
  scope: 'usage:read';
  allowed_source_id: null;
  installation_id: string;
  expires_at_utc: string | null;
  server_time_utc: string;
}

export interface RelayRedeem extends RelayIdentity {
  token: string;
  expires_at_utc: string;
}

export interface RelayMe extends RelayIdentity {
  label: string;
  revoked_at_utc: null;
  active_epoch: null;
  staging_epoch: null;
}

export interface RelayTotals {
  input_uncached: string;
  cache_read: string;
  cache_write_5m: string;
  cache_write_1h: string;
  cache_write: string;
  output_tokens: string;
  reasoning_tokens: string;
  request_count: string;
  attempt_count: string;
  event_count: string;
  unpriced_count: string;
  known_cost_count: string;
  known_cost_micro_usd: string | null;
}

interface RelayLiveCost {
  known_cost_micro_usd: string | null;
  unpriced_count: string;
  cost_micro_usd: string | null;
}

export interface RelayWeeklyTotals extends RelayTotals, RelayLiveCost {
  total_tokens: string;
}

export interface RelaySource {
  source_id: string;
  device_label: string;
  active_epoch: number | null;
  rebuilding: boolean;
  coverage_status: string;
  coverage_flags: string[];
  last_success_at_utc: string | null;
  last_attempt_at_utc: string | null;
  coverage_start_utc: string | null;
  coverage_end_utc: string | null;
  sync_issue: string | null;
  suspect_clock_count: string;
  totals: RelayTotals;
}

export interface RelayWeeklySource extends RelaySource {
  totals: RelayWeeklyTotals;
}

export interface RelayModelUsage {
  provider: string;
  model: string | null;
  totals: RelayWeeklyTotals;
}

export interface RelayProviderUsage {
  provider: string;
  totals: RelayProviderTotals;
}

interface RelayProviderTotals extends RelayLiveCost {
  total_tokens: string;
  event_count: string;
}

export type RelayUsageDays = 1 | 7 | 30;

export interface RelayDailyUsage {
  date: string;
  totals: RelayWeeklyTotals;
}

export interface RelayQuotaSnapshot {
  provider: string;
  account_ref: string;
  pool_id: string;
  window_minutes: number;
  used_bps: number;
  resets_at_utc: string;
  source_as_of_utc: string;
  received_at_utc: string;
  last_source_id: string;
  stale: boolean;
}

export interface RelayCoverage {
  from: string;
  to: string;
  server_time_utc: string;
  sources: RelaySource[];
}

export interface RelayWeekly {
  from: string;
  to: string;
  days: RelayUsageDays;
  as_of_utc: string;
  server_time_utc: string;
  totals: RelayWeeklyTotals;
  possible_duplicate: boolean;
  daily?: RelayDailyUsage[];
  by_provider_model: RelayModelUsage[];
  sources: RelayWeeklySource[];
  weekly_quota_snapshots: RelayQuotaSnapshot[];
  clockOffsetMs?: number;
}

export type RelaySyncIssue = 'auth' | 'network' | 'http' | 'redirect' | 'schema';
export type RelayRefreshStatus = 'completed' | 'offline' | 'cooldown' | 'timeout' | 'failed';

export interface RelayRefreshSource {
  source_id: string;
  status: 'completed' | 'cooldown' | 'timeout' | 'failed';
  completed_at_utc?: string;
}

export interface RelayRefreshResult {
  status: RelayRefreshStatus;
  request_id?: string;
  retry_after_sec?: number;
  sources: RelayRefreshSource[];
  server_time_utc: string;
  clockOffsetMs?: number;
}

interface RelayRefreshTriggerError {
  status: 'trigger_error';
}

export type RelayRefreshOutcome = RelayRefreshResult | RelayRefreshTriggerError;

export interface RelayConnectionState {
  connectionId: string;
  origin: string;
  principalId: string;
  scope: 'usage:read';
  expiresAtUtc?: string;
  state: 'verifying' | 'paired' | 'auth_required';
  lastSyncAtMs?: number;
  lastAttemptAtMs?: number;
  lastError?: RelaySyncIssue;
  weeklyCache?: RelayWeekly;
}

/** Convert the wire timestamp at millisecond precision while preserving its full string in the cache. */
export function relayUtcMs(value: string): number {
  return Date.parse(value.replace(/\.(\d{3})\d+Z$/, '.$1Z'));
}

function instant(value: string): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)) return false;
  const ms = relayUtcMs(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19);
}

function instantOrder(value: string): string {
  return value.slice(0, 19) + value.slice(19, -1).replace(/^\./, '').padEnd(9, '0');
}

function nullableInstant(value: string | null): boolean {
  return value === null || instant(value);
}

function onlyKeys(value: Object, allowed: string[]): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.includes(key));
}

function id(value: string): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
}

function label(value: string): boolean {
  return typeof value === 'string' && value.length >= 1 && value.length <= 120 && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function whole(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function decimal(value: string): boolean {
  // Aggregates can exceed the producer's per-event decimal length limit.
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value);
}

export function isRelayCredential(value: string): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value);
}

export function parseRelayRefresh(json: string, receivedAtMs?: number): RelayRefreshResult | null {
  try {
    const v = JSON.parse(json) as RelayRefreshResult;
    if (!onlyKeys(v, ['status', 'request_id', 'retry_after_sec', 'sources', 'server_time_utc']) ||
      !['completed', 'offline', 'cooldown', 'timeout', 'failed'].includes(v.status) ||
      !instant(v.server_time_utc) || !Array.isArray(v.sources)) return null;
    const requested = v.status !== 'offline' && v.status !== 'cooldown';
    if (requested ? typeof v.request_id !== 'string' ||
      !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(v.request_id) :
      v.request_id !== undefined) return null;
    if (v.status === 'cooldown' ? v.retry_after_sec === undefined || !whole(v.retry_after_sec) :
      v.retry_after_sec !== undefined) return null;
    if ((v.status === 'offline') !== (v.sources.length === 0)) return null;
    const seen = new Set<string>();
    for (const source of v.sources) {
      if (!onlyKeys(source, ['source_id', 'status', 'completed_at_utc']) || !id(source.source_id) ||
        seen.has(source.source_id) || !['completed', 'cooldown', 'timeout', 'failed'].includes(source.status) ||
        (source.completed_at_utc !== undefined && !instant(source.completed_at_utc))) return null;
      seen.add(source.source_id);
    }
    if (receivedAtMs !== undefined && Number.isFinite(receivedAtMs)) {
      v.clockOffsetMs = relayUtcMs(v.server_time_utc) - receivedAtMs;
    }
    return v;
  } catch (_) {
    return null;
  }
}

export function relayRefreshStatusMessage(result: RelayRefreshOutcome): string {
  switch (result.status) {
    case 'trigger_error': return '触发电脑刷新失败，已显示 Relay 用量';
    case 'offline': return '电脑离线，已显示缓存用量';
    case 'cooldown': return result.retry_after_sec !== undefined && result.retry_after_sec > 0
      ? `刷新冷却中，${result.retry_after_sec} 秒后可重试` : '刚刚已刷新，已显示最新数据';
    case 'timeout': return '电脑正在采集中，稍后可再次同步';
    case 'failed': return '电脑采集暂未完成，已显示缓存数据';
    case 'completed': return result.sources.some((source) => source.status !== 'completed')
      ? '部分电脑已完成采集，已读取 Relay 用量' : '已同步电脑最新用量';
  }
}

export function parseRelayHealth(json: string): RelayHealth | null {
  try {
    const v = JSON.parse(json) as RelayHealth;
    if (!onlyKeys(v, ['ok', 'protocol', 'schema_version', 'artifact_digest', 'server_time_utc']) ||
      typeof v.ok !== 'boolean' || v.protocol !== 'subpulse-v2' || !whole(v.schema_version) ||
      (v.artifact_digest !== undefined && (typeof v.artifact_digest !== 'string' || !/^[a-f0-9]{64}$/.test(v.artifact_digest))) ||
      !instant(v.server_time_utc)) return null;
    return v;
  } catch (_) {
    return null;
  }
}

const IDENTITY_KEYS: string[] = ['principal_id', 'workspace_id', 'scope', 'allowed_source_id', 'installation_id',
  'expires_at_utc', 'server_time_utc'];

function readIdentity(v: RelayIdentity): boolean {
  return id(v.principal_id) && id(v.workspace_id) && v.scope === 'usage:read' &&
    v.allowed_source_id === null && id(v.installation_id) && nullableInstant(v.expires_at_utc) && instant(v.server_time_utc);
}

export function parseRelayRedeem(json: string): RelayRedeem | null {
  try {
    const v = JSON.parse(json) as RelayRedeem;
    if (!onlyKeys(v, IDENTITY_KEYS.concat('token')) || !readIdentity(v) || !instant(v.expires_at_utc) ||
      !isRelayCredential(v.token)) return null;
    return v;
  } catch (_) {
    return null;
  }
}

export function parseRelayMe(json: string): RelayMe | null {
  try {
    const v = JSON.parse(json) as RelayMe;
    if (!onlyKeys(v, IDENTITY_KEYS.concat(['label', 'revoked_at_utc', 'active_epoch', 'staging_epoch'])) ||
      !readIdentity(v) || !label(v.label) || v.revoked_at_utc !== null || v.active_epoch !== null ||
      v.staging_epoch !== null) return null;
    return v;
  } catch (_) {
    return null;
  }
}

const TOTAL_KEYS: string[] = ['input_uncached', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'cache_write',
  'output_tokens', 'reasoning_tokens', 'request_count', 'attempt_count', 'event_count', 'unpriced_count',
  'known_cost_count', 'known_cost_micro_usd'];

function totals(v: RelayTotals, allowed: string[]): boolean {
  return onlyKeys(v, allowed) && decimal(v.input_uncached) && decimal(v.cache_read) &&
    decimal(v.cache_write_5m) && decimal(v.cache_write_1h) && decimal(v.cache_write) &&
    decimal(v.output_tokens) && decimal(v.reasoning_tokens) && decimal(v.request_count) &&
    decimal(v.attempt_count) && decimal(v.event_count) && decimal(v.unpriced_count) &&
    decimal(v.known_cost_count) && (v.known_cost_micro_usd === null || decimal(v.known_cost_micro_usd));
}

const WEEKLY_TOTAL_KEYS: string[] = TOTAL_KEYS.concat(['total_tokens', 'cost_micro_usd']);

function weeklyTotals(v: RelayWeeklyTotals): boolean {
  return totals(v, WEEKLY_TOTAL_KEYS) && decimal(v.total_tokens) &&
    (v.cost_micro_usd === null || decimal(v.cost_micro_usd));
}

const COVERAGE_FLAGS: string[] = ['sync_stalled', 'known_gap', 'partial_coverage', 'unassigned_usage',
  'unpriced_usage', 'observed_zero'];

function source(v: RelaySource): boolean {
  return onlyKeys(v, ['source_id', 'device_label', 'active_epoch', 'rebuilding', 'coverage_status', 'coverage_flags',
    'last_success_at_utc', 'last_attempt_at_utc', 'coverage_start_utc', 'coverage_end_utc', 'sync_issue',
    'suspect_clock_count', 'totals']) && id(v.source_id) && label(v.device_label) &&
    (v.active_epoch === null || whole(v.active_epoch)) && typeof v.rebuilding === 'boolean' &&
    Array.isArray(v.coverage_flags) && v.coverage_flags.every((flag) => COVERAGE_FLAGS.includes(flag)) &&
    v.coverage_status === (v.coverage_flags[0] ?? 'observed_usage') && nullableInstant(v.last_success_at_utc) &&
    nullableInstant(v.last_attempt_at_utc) && nullableInstant(v.coverage_start_utc) &&
    nullableInstant(v.coverage_end_utc) && (v.sync_issue === null ||
      ['cursor_scope_changed', 'feed_unavailable', 'clock_skew', 'rebuild_required'].includes(v.sync_issue)) &&
    decimal(v.suspect_clock_count);
}

function range(from: string, to: string, serverTime: string): boolean {
  return instant(from) && instant(to) && instant(serverTime) && instantOrder(from) < instantOrder(to);
}

export function parseRelayCoverage(json: string): RelayCoverage | null {
  try {
    const v = JSON.parse(json) as RelayCoverage;
    if (!onlyKeys(v, ['from', 'to', 'server_time_utc', 'sources']) || !range(v.from, v.to, v.server_time_utc) ||
      !Array.isArray(v.sources) || !v.sources.every((row) => source(row) && totals(row.totals, TOTAL_KEYS))) return null;
    return v;
  } catch (_) {
    return null;
  }
}

function quota(v: RelayQuotaSnapshot): boolean {
  return onlyKeys(v, ['provider', 'account_ref', 'pool_id', 'window_minutes', 'used_bps', 'resets_at_utc',
    'source_as_of_utc', 'received_at_utc', 'last_source_id', 'stale']) && v.window_minutes === 10080 &&
    whole(v.used_bps) && v.used_bps <= 10000 && id(v.provider) && id(v.account_ref) && id(v.pool_id) &&
    id(v.last_source_id) && instant(v.resets_at_utc) && instant(v.source_as_of_utc) &&
    instant(v.received_at_utc) && typeof v.stale === 'boolean';
}

function usageWindow(v: RelayWeekly, timeZone?: string): boolean {
  if (v.days !== 1 && v.days !== 7 && v.days !== 30) return false;
  if (!instant(v.from) || !instant(v.to) || !instant(v.server_time_utc) || !instant(v.as_of_utc) ||
    instantOrder(v.as_of_utc) !== instantOrder(v.to)) return false;
  const from = relayUtcMs(v.from);
  const to = relayUtcMs(v.to);
  if (v.daily === undefined) {
    return v.days === 7 && to - from === WEEK_MS &&
      instantOrder(v.to).slice(19) === instantOrder(v.from).slice(19);
  }
  if (!Array.isArray(v.daily) || v.daily.length !== v.days) return false;
  const firstDate = v.daily[0]?.date;
  if (typeof firstDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(firstDate)) return false;
  const firstLocalDay = Date.parse(firstDate + 'T00:00:00Z');
  if (instantOrder(v.from).slice(19) !== '000000000' || to < from ||
    !v.daily.every((row, i) => onlyKeys(row, ['date', 'totals']) && weeklyTotals(row.totals) &&
      row.date === new Date(firstLocalDay + i * DAY_MS).toISOString().slice(0, 10))) return false;
  if (timeZone !== undefined) {
    // The first boundary can advance past midnight when a zone skips that wall time.
    return localDateInZone(from - 1, timeZone) < firstDate && localDateInZone(from, timeZone) >= firstDate &&
      v.daily[v.days - 1].date === localDateInZone(to, timeZone);
  }
  const offset = (firstLocalDay - from) / 60_000;
  return Number.isInteger(offset) && offset >= -720 && offset <= 840 &&
    to >= from + (v.days - 1) * DAY_MS && to < from + v.days * DAY_MS;
}

export function parseRelayWeekly(json: string, receivedAtMs?: number, timeZone?: string): RelayWeekly | null {
  try {
    const v = JSON.parse(json) as RelayWeekly;
    if (!onlyKeys(v, ['from', 'to', 'days', 'as_of_utc', 'server_time_utc', 'totals', 'possible_duplicate',
      'by_provider_model', 'sources', 'weekly_quota_snapshots', 'daily']) ||
      !usageWindow(v, timeZone) ||
      typeof v.possible_duplicate !== 'boolean' || !weeklyTotals(v.totals) ||
      !Array.isArray(v.by_provider_model) || !v.by_provider_model.every((row) =>
        onlyKeys(row, ['provider', 'model', 'totals']) && id(row.provider) &&
        (row.model === null || id(row.model)) && weeklyTotals(row.totals)) ||
      !Array.isArray(v.sources) || !v.sources.every((row) => source(row) && weeklyTotals(row.totals)) ||
      !Array.isArray(v.weekly_quota_snapshots)) return null;
    v.weekly_quota_snapshots = v.weekly_quota_snapshots.filter((row) => quota(row));
    if (receivedAtMs !== undefined && Number.isFinite(receivedAtMs)) {
      v.clockOffsetMs = relayUtcMs(v.server_time_utc) - receivedAtMs;
    }
    return v;
  } catch (_) {
    return null;
  }
}

export function providerDisplayName(provider: string): string {
  switch (provider.toLowerCase()) {
    case 'agy': return 'Antigravity';
    case 'codex': return 'Codex';
    case 'cursor': return 'Cursor';
    case 'devin': return 'Devin';
    case 'kimi-code': return 'Kimi Code';
    case 'claude-cage': return 'Claude usage snapshot';
    case 'claude-code': return 'Claude Code';
    case 'claude': return 'Claude';
    case 'opencode': return 'OpenCode';
    case 'dsh': return 'DSH';
    case 'zcode': return 'ZCode';
    default: return provider;
  }
}

export function aggregateRelayByProvider(rows: RelayModelUsage[]): RelayProviderUsage[] {
  const groups = new Map<string, RelayProviderUsage>();
  for (const row of rows) {
    const provider = providerDisplayName(row.provider);
    const key = provider.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { provider: provider, totals: {
        total_tokens: '0', event_count: '0', unpriced_count: '0', known_cost_micro_usd: null, cost_micro_usd: null
      } };
      groups.set(key, group);
    }
    const totals = group.totals;
    totals.total_tokens = (BigInt(totals.total_tokens) + BigInt(row.totals.total_tokens)).toString();
    totals.event_count = (BigInt(totals.event_count) + BigInt(row.totals.event_count)).toString();
    totals.unpriced_count = (BigInt(totals.unpriced_count) + BigInt(row.totals.unpriced_count)).toString();
    if (row.totals.known_cost_micro_usd !== null) {
      totals.known_cost_micro_usd = (BigInt(totals.known_cost_micro_usd ?? '0') +
        BigInt(row.totals.known_cost_micro_usd)).toString();
    }
    totals.cost_micro_usd = totals.unpriced_count === '0' ? totals.known_cost_micro_usd : null;
  }
  return Array.from(groups.values()).sort((a, b) => {
    const difference = BigInt(b.totals.total_tokens) - BigInt(a.totals.total_tokens);
    return difference === 0n ? a.provider.localeCompare(b.provider) : difference > 0n ? 1 : -1;
  });
}

/** Formats the known subtotal. Callers badge partial pricing separately. */
export function formatLiveCostCompact(totals: RelayLiveCost): string {
  const known = totals.cost_micro_usd ?? totals.known_cost_micro_usd;
  if (known === null && totals.unpriced_count !== '0') return '未计价';
  const cents = divRoundHalfUp(BigInt(known ?? '0'), 10000n);
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export function formatRelayQuotaPoolName(provider: string, poolId: string): string {
  const displayName: string = providerDisplayName(provider);
  const providerKey: string = provider.toLowerCase();
  const poolKey: string = poolId.toLowerCase();
  const cleanedPool: string = poolKey.replace(/^(magpie_|gateway_)/, '');
  if (cleanedPool === '' || cleanedPool === 'default' || cleanedPool === 'weekly' || cleanedPool === 'primary' ||
    cleanedPool === providerKey || cleanedPool === displayName.toLowerCase()) return displayName;
  return `${displayName} · ${cleanedPool}`;
}

export function formatRelayModelName(model: string): string {
  const match: RegExpMatchArray | null = model.match(/^model_([a-f0-9]{16,})$/i);
  return match ? `模型 #${match[1].slice(0, 6)}` : model;
}

export interface RelayQuotaReading extends QuotaReading {
  name: string;
  provider: string;
  accountRef: string;
  poolId: string;
}

export function buildRelayQuotaReadings(weekly: RelayWeekly, nowMs: number): RelayQuotaReading[] {
  const readings = new Map<string, RelayQuotaReading>();
  for (const row of weekly.weekly_quota_snapshots) {
    if (!quota(row)) continue;
    const start = new Date(relayUtcMs(row.resets_at_utc) - WEEK_MS).toISOString();
    const key = JSON.stringify([row.provider, row.account_ref, row.pool_id]);
    const reading: RelayQuotaReading = {
      subscriptionId: key, window: 'weekly', name: formatRelayQuotaPoolName(row.provider, row.pool_id),
      provider: row.provider, accountRef: row.account_ref, poolId: row.pool_id,
      remainingFraction: (10000 - row.used_bps) / 10000, resetAtUtc: row.resets_at_utc,
      observedAtUtc: row.source_as_of_utc, windowStartUtc: start,
      sourceStale: row.stale || nowMs + (weekly.clockOffsetMs ?? 0) >= relayUtcMs(row.resets_at_utc),
      sourceMaxAgeMs: RELAY_QUOTA_MAX_AGE_MS,
      clockOffsetMs: weekly.clockOffsetMs
    };
    const previous = readings.get(key);
    if (!previous || instantOrder(reading.observedAtUtc) > instantOrder(previous.observedAtUtc) ||
      (instantOrder(reading.observedAtUtc) === instantOrder(previous.observedAtUtc) &&
      instantOrder(reading.resetAtUtc) > instantOrder(previous.resetAtUtc))) readings.set(key, reading);
  }
  return Array.from(readings.values());
}

function staleRelayReading(reading: RelayQuotaReading): RelayQuotaReading {
  return {
    subscriptionId: reading.subscriptionId,
    window: reading.window,
    name: reading.name,
    provider: reading.provider,
    accountRef: reading.accountRef,
    poolId: reading.poolId,
    remainingFraction: reading.remainingFraction,
    resetAtUtc: reading.resetAtUtc,
    observedAtUtc: reading.observedAtUtc,
    windowStartUtc: reading.windowStartUtc,
    sourceStale: true,
    sourceMaxAgeMs: reading.sourceMaxAgeMs,
    clockOffsetMs: reading.clockOffsetMs
  };
}

export interface RelayQuotaView {
  quota: WidgetQuota;
  provider: string;
  accountRef: string;
  poolId: string;
  periodKey: string;
  ended: boolean;
}

export function relayQuotaDismissalPrefix(connectionId: string): string {
  return JSON.stringify(['relay', connectionId]).slice(0, -1) + ',';
}

function buildRelayQuotaViews(weekly: RelayWeekly, nowMs: number, cachedOnly: boolean,
  connectionId: string, dismissedQuotas: string[]): RelayQuotaView[] {
  return buildRelayQuotaReadings(weekly, nowMs)
    .filter((reading) => isAllowedQuotaWindow(reading.window))
    .map((reading) => assessQuota(cachedOnly ? staleRelayReading(reading) : reading, nowMs))
    .sort((a, b) => compareQuotaUrgency(a, b) || a.reading.subscriptionId.localeCompare(b.reading.subscriptionId))
    .map((a): RelayQuotaView => {
      const reading = a.reading as RelayQuotaReading;
      const periodKey = JSON.stringify(['relay', connectionId, reading.provider, reading.accountRef, reading.poolId,
        instantOrder(reading.resetAtUtc)]);
      return {
        quota: {
          name: reading.name, window: reading.window as PlanQuotaWindow, state: a.state,
          remainingFraction: a.remainingFraction, resetAtUtc: a.resetAtUtc, runsOutAtUtc: a.runsOutAtUtc
        },
        provider: reading.provider, accountRef: reading.accountRef, poolId: reading.poolId, periodKey: periodKey,
        ended: a.unknownReason === 'reset_since_reading'
      };
    })
    .filter((item) => !dismissedQuotas.includes(item.periodKey));
}

export function buildRelayWidgetQuotas(weekly: RelayWeekly, nowMs: number, cachedOnly: boolean = false): WidgetQuota[] {
  return buildRelayQuotaViews(weekly, nowMs, cachedOnly, '', []).map((item) => item.quota);
}

export function relayConnectionQuotaViews(state: RelayConnectionState, nowMs: number,
  dismissedQuotas: string[] = []): RelayQuotaView[] {
  return state.weeklyCache
    ? buildRelayQuotaViews(state.weeklyCache, nowMs, state.state !== 'paired' || state.lastError !== undefined,
      state.connectionId, dismissedQuotas)
    : [];
}

export function relayConnectionQuotas(state: RelayConnectionState, nowMs: number, dismissedQuotas: string[] = []): WidgetQuota[] {
  return relayConnectionQuotaViews(state, nowMs, dismissedQuotas).map((item) => item.quota);
}

export function relayStatusLabel(state: RelayConnectionState): string {
  if (state.state === 'auth_required') return '需重新配对';
  if (state.lastError) return '同步失败';
  return state.state === 'verifying' ? '正在验证连接' : '已连接';
}

export function relaySyncErrorMessage(state: RelayConnectionState): string {
  if (state.state === 'auth_required' || state.lastError === 'auth') return 'Relay 配对已失效，请在设置中重新配对';
  if (state.lastError === 'network') return '无法连接 Relay 服务器，请检查网络';
  if (state.lastError === 'http') return 'Relay 服务器返回错误，请稍后重试';
  if (state.lastError === 'redirect') return 'Relay 地址发生重定向，请检查配对地址';
  if (state.lastError === 'schema') return 'Relay 返回的数据格式不兼容，请检查服务器版本';
  return '';
}

export function relaySourceNotice(state: RelayConnectionState, zone: string): string {
  const sources = state.weeklyCache?.sources;
  if (!sources) return '';
  if (sources.length === 0) return '已连接 Relay，暂无电脑端上传数据';
  const stalled = sources.filter((source) => source.coverage_flags.includes('sync_stalled'));
  if (stalled.length === 0) return '';
  let lastUpload = 0;
  for (const source of stalled) {
    if (source.last_success_at_utc) lastUpload = Math.max(lastUpload, relayUtcMs(source.last_success_at_utc));
  }
  const lastDate = lastUpload > 0 ? `（停滞来源最近上传：${localDateInZone(lastUpload, zone)}）` : '';
  return `已连接 Relay，但电脑端最近未上传新数据${lastDate}`;
}

/** Prefer a usable active source, then its latest successful collection. */
export function primaryRelaySource(sources: RelaySource[]): RelaySource | undefined {
  return sources.slice().sort((a, b) => {
    const activeA = a.active_epoch !== null && !a.rebuilding && !!a.last_success_at_utc;
    const activeB = b.active_epoch !== null && !b.rebuilding && !!b.last_success_at_utc;
    if (activeA !== activeB) return activeA ? -1 : 1;
    const lastA = a.last_success_at_utc ? instantOrder(a.last_success_at_utc) : '';
    const lastB = b.last_success_at_utc ? instantOrder(b.last_success_at_utc) : '';
    return lastB.localeCompare(lastA) || a.source_id.localeCompare(b.source_id);
  })[0];
}

export function relayCoverageLabel(flag: string): string {
  switch (flag) {
    case 'sync_stalled': return '同步停滞';
    case 'known_gap': return '已知缺口';
    case 'partial_coverage': return '覆盖不完整';
    case 'observed_zero': return '已观测零用量';
    case 'unassigned_usage': return '用量未归属';
    case 'unpriced_usage': return '有未计价用量';
    default: return '已观测用量';
  }
}

export function formatRelayMicroUsd(value: string): string {
  const micro = BigInt(value);
  const fraction = (micro % 1000000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `US$ ${micro / 1000000n}.${fraction}`;
}
