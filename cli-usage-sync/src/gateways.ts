import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WeeklyQuotaSnapshot } from './protocol.ts';
import { canonical, exactKeys, fail, instant, object, pseudonym, utc } from './usage.ts';

export type GatewayKind = 'magpie';

export interface GatewayEntry {
  kind: GatewayKind;
  name: string;
  url: string;
  token?: string;
  kept_only?: boolean;
}

export interface GatewayConfigFile {
  gateways: GatewayEntry[];
}

export interface GatewayReadResult {
  snapshots: WeeklyQuotaSnapshot[];
  warnings: string[];
}

const MAX_RESPONSE_BYTES = 256 * 1024;
const TIMEOUT_MS = 3_000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const RESTRICTED_PATTERN = /(?:claude|anthropic)/i;
const FIVE_HOUR_PATTERN = /(?:^|[^a-z0-9])(5\s*h|5\s*hours?|five_hour|300\s*m?)(?:$|[^a-z0-9])/i;
const WEEKLY_PATTERN = /^(?:weekly|week|7d|7\s*days?|10080)$/i;

export function assertSafeLoopbackUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return fail('invalid_gateway_url');
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) ||
      url.username || url.password || rawUrl.trim() !== rawUrl) {
    return fail('unsafe_gateway_url');
  }
  return url;
}

function slugId(input: string, fallback: string): string {
  const cleaned = input.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : fallback;
}

function isRestrictedText(value: unknown): boolean {
  return typeof value === 'string' && RESTRICTED_PATTERN.test(value);
}

function parsePercentFraction(win: Record<string, unknown>): number | null {
  const usedPct = win.used_percent ?? win.usedPercent;
  if (typeof usedPct === 'number' && Number.isFinite(usedPct) && usedPct >= 0 && usedPct <= 100) {
    return usedPct / 100;
  }
  const remPct = win.remaining_percent ?? win.remainingPercent;
  if (typeof remPct === 'number' && Number.isFinite(remPct) && remPct >= 0 && remPct <= 100) {
    return 1 - remPct / 100;
  }
  const limit = win.limit;
  const used = win.used;
  const remaining = win.remaining;
  if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
    if (typeof used === 'number' && Number.isFinite(used) && used >= 0) {
      return Math.min(1, Math.max(0, used / limit));
    }
    if (typeof remaining === 'number' && Number.isFinite(remaining) && remaining >= 0) {
      return Math.min(1, Math.max(0, 1 - remaining / limit));
    }
  }
  if (limit === undefined && typeof used === 'number' && Number.isFinite(used) && used >= 0 && used <= 100) {
    return used / 100;
  }
  if (limit === undefined && typeof remaining === 'number' && Number.isFinite(remaining) && remaining >= 0 && remaining <= 100) {
    return 1 - remaining / 100;
  }
  return null;
}

function parseInstantValue(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    const ms = value < 1e11 ? value * 1000 : value;
    if (ms < 253402300800000) return utc(Math.round(ms));
  }
  if (typeof value === 'string') return instant(value);
  return undefined;
}

function isWeeklyWindow(win: Record<string, unknown>): boolean {
  if (win.window_minutes === 10080 || win.windowMinutes === 10080) return true;
  if (typeof win.window_minutes === 'number' && win.window_minutes !== 10080) return false;
  if (typeof win.windowMinutes === 'number' && win.windowMinutes !== 10080) return false;
  const label = [win.window, win.duration, win.name, win.key].find(v => typeof v === 'string' && v.trim().length > 0);
  if (typeof label !== 'string') return false;
  if (FIVE_HOUR_PATTERN.test(label)) return false;
  return WEEKLY_PATTERN.test(label.trim());
}

export function loadGatewayConfig(directory: string): GatewayConfigFile {
  const path = join(directory, 'gateways.json');
  if (!existsSync(path)) return { gateways: [] };
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return fail('unsafe_gateway_config');
  let raw: Record<string, unknown> | undefined;
  try {
    raw = object(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return fail('invalid_gateway_config');
  }
  if (!raw || !exactKeys(raw, ['gateways']) || !Array.isArray(raw.gateways)) {
    return fail('invalid_gateway_config');
  }
  const gateways: GatewayEntry[] = [];
  for (const item of raw.gateways) {
    const row = object(item);
    if (!row || typeof row.kind !== 'string' || row.kind !== 'magpie' ||
        typeof row.name !== 'string' || !row.name.trim() ||
        typeof row.url !== 'string' || !row.url.trim()) {
      return fail('invalid_gateway_config');
    }
    const allowed = ['kind', 'name', 'url', 'token', 'kept_only'];
    if (Object.keys(row).some(key => !allowed.includes(key))) return fail('invalid_gateway_config');
    if (row.token !== undefined && typeof row.token !== 'string') return fail('invalid_gateway_config');
    if (row.kept_only !== undefined && typeof row.kept_only !== 'boolean') return fail('invalid_gateway_config');
    assertSafeLoopbackUrl(row.url);
    gateways.push({
      kind: 'magpie',
      name: row.name.trim(),
      url: row.url.trim(),
      ...(row.token ? { token: row.token } : {}),
      ...(row.kept_only !== undefined ? { kept_only: row.kept_only } : {})
    });
  }
  return { gateways };
}

export function extractMagpieWeeklyQuotas(
  payload: unknown,
  gatewayName: string,
  salt: string,
  observation: string
): WeeklyQuotaSnapshot[] {
  let entries: unknown[] = [];
  if (Array.isArray(payload)) {
    entries = payload;
  } else {
    const wrapped = object(payload);
    if (wrapped && Array.isArray(wrapped.quotas)) entries = wrapped.quotas;
    else if (wrapped && Array.isArray(wrapped.data)) entries = wrapped.data;
    else return [];
  }

  const results: WeeklyQuotaSnapshot[] = [];
  for (const rawItem of entries) {
    const item = object(rawItem);
    if (!item || typeof item.error === 'string' && item.error.trim().length > 0) continue;
    const rawProvider = typeof item.provider === 'string' ? item.provider.trim() : '';
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const rawUser = typeof item.user === 'string' ? item.user.trim() : '';
    if (!rawProvider) continue;
    // Strict safety red line: never query or store Claude/Anthropic quotas from gateway.
    if (isRestrictedText(rawProvider) || isRestrictedText(rawName) || isRestrictedText(gatewayName)) continue;

    const windows = Array.isArray(item.windows) ? item.windows : [];
    const observedRaw = parseInstantValue(item.readAt ?? item.read_at ?? item.observedAt ?? item.observed_at);
    const sourceAsOf = observedRaw && observedRaw <= observation ? observedRaw : observation;

    for (const rawWin of windows) {
      const win = object(rawWin);
      if (!win || !isWeeklyWindow(win)) continue;
      const frac = parsePercentFraction(win);
      const resetsAt = parseInstantValue(win.resetsAt ?? win.resets_at ?? win.resets_at_utc);
      if (frac === null || !resetsAt) continue;

      const providerSlug = slugId(rawProvider, 'magpie');
      const poolId = slugId(`magpie_${providerSlug}`, 'magpie');
      if (isRestrictedText(providerSlug) || isRestrictedText(poolId)) continue;
      const accountRef = `gw_${pseudonym(salt, 'gateway-account', canonical({
        gateway: gatewayName,
        provider: rawProvider,
        account: rawUser || rawName || rawProvider
      })).slice(0, 16)}`;

      results.push({
        provider: providerSlug,
        account_ref: accountRef,
        pool_id: poolId,
        window_minutes: 10080,
        used_bps: Math.min(10000, Math.max(0, Math.round(frac * 10000))),
        resets_at_utc: resetsAt,
        source_as_of_utc: sourceAsOf
      });
    }
  }
  return results;
}

async function fetchJsonBounded(url: URL, token?: string): Promise<unknown> {
  const response = await fetch(url.toString(), {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
  if (!response.ok) {
    await response.body?.cancel();
    return fail(`gateway_http_${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) return fail('invalid_gateway_response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      return fail('gateway_response_too_large');
    }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export async function readLocalGatewayQuotas(
  directory: string,
  salt: string,
  observation: string
): Promise<GatewayReadResult> {
  let cfg: GatewayConfigFile;
  try {
    cfg = loadGatewayConfig(directory);
  } catch (error) {
    const code = error instanceof Error ? error.message : 'gateway_config_error';
    return { snapshots: [], warnings: [code] };
  }
  if (!cfg.gateways.length) return { snapshots: [], warnings: [] };

  const snapshots: WeeklyQuotaSnapshot[] = [];
  const warnings: string[] = [];

  for (const gw of cfg.gateways) {
    if (isRestrictedText(gw.name) || isRestrictedText(gw.url)) {
      warnings.push(`skipped_restricted_gateway:${gw.name}`);
      continue;
    }
    try {
      const target = assertSafeLoopbackUrl(gw.url);
      if (target.pathname === '/' || target.pathname === '') {
        target.pathname = '/v1/magpie/quotas';
      }
      if (gw.kept_only !== false && !target.searchParams.has('kept')) {
        target.searchParams.set('kept', '1');
      }
      const payload = await fetchJsonBounded(target, gw.token);
      snapshots.push(...extractMagpieWeeklyQuotas(payload, gw.name, salt, observation));
    } catch (error) {
      warnings.push(`gateway_unreachable:${gw.name}:${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  return { snapshots, warnings };
}
