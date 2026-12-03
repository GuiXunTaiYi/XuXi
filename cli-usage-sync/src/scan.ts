import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { blankCodex, cage, claude, codex, codexWeeklyQuota, kimi } from './adapters.ts';
import type { CodexContext } from './adapters.ts';
import { ccSwitchCheckpoint, readCcSwitch } from './ccswitch.ts';
import type { CcSwitchState } from './ccswitch.ts';
import type { WeeklyQuotaSnapshot } from './protocol.ts';
import { readLocalGatewayQuotas } from './gateways.ts';
import { completeLines, discover, fingerprint, logRoot, openLog, readSnapshot } from './logs.ts';
import { progress, scanSources } from './state.ts';
import type { Paired } from './state.ts';
import { billable, canonical, loadPricing, meters, object, project, sha256, utc } from './usage.ts';
import type { Amounts, LogSource, Observation, Source, Upsert } from './usage.ts';

const QUOTA_MAP_CHECKPOINT = '__weekly_quotas_v2__';
type LogState = { source: LogSource; identity: string; offset: number; lines: number; anchor: string; context: CodexContext; gap: boolean;
  weeklyQuota?: WeeklyQuotaSnapshot | null };
type FileState = LogState | CcSwitchState;
type EventState = { row: Observation; seq: string; digest: string };
type Summary = { source: Source; discovered: number; queued_changes: number; skipped_or_incomplete: boolean; totals: Amounts };
type WeeklySummary = { source: Source; totals: Amounts; total_tokens: string; cost_micro_usd: string | null;
  known_cost_micro_usd: string | null; unpriced_count: number; event_count: number; skipped_or_incomplete: boolean };
const zero = () => Object.fromEntries(meters.map(meter => [meter, '0'])) as Amounts;
const readValue = <T>(result: { value?: unknown } | undefined) => result ? JSON.parse(String(result.value)) as T : undefined;
const mutable = (source: Source) => source === 'claude-cage' || source === 'claude-code';

export async function scan(db: DatabaseSync, local: Paired, directory: string, home: string, observation: string, includeWeekly = false) {
  const pricing = loadPricing(join(directory, 'pricing.json'), local.salt);
  const fileStates = new Map<string, FileState>();
  const eventStates = new Map<string, EventState>();
  const discovered = new Map<string, Observation>();
  const aliases = new Set<string>();
  const seenFiles = new Set<string>();
  const summary = new Map<Source, Summary>();
  const changes = new Map<string, Upsert>();
  const previousFile = db.prepare('SELECT value FROM file_checkpoints WHERE id=?');
  const previousEvent = db.prepare('SELECT value FROM event_checkpoints WHERE id=?');
  const previousAlias = db.prepare('SELECT 1 FROM duplicate_keys WHERE id=?');
  const occurrenceLimit = Date.parse(observation) + 300_000;
  const sources = scanSources(local);
  const ccSwitchEnabled = sources.includes('cc-switch');
  let ccSwitchUnavailable = false;

  function accept(row: Observation) {
    const existing = discovered.get(row.id) ?? readValue<EventState>(previousEvent.get(row.id))?.row;
    if (row.duplicateKey && !existing) {
      if (aliases.has(row.duplicateKey) || previousAlias.get(row.duplicateKey)) return;
      aliases.add(row.duplicateKey);
    }
    if (!existing || row.source === 'cc-switch' || (mutable(row.source) && row.revision >= existing.revision &&
        meters.every(meter => BigInt(row.amounts[meter]) >= BigInt(existing.amounts[meter])))) {
      discovered.set(row.id, existing && row.source === 'claude-code' ? { ...row, at: existing.at } : row);
    } else if (!discovered.has(row.id)) {
      // A repeated immutable record still counts as found in this scan, with its committed values.
      discovered.set(row.id, existing);
    }
  }

  for (const source of sources) {
    const result: Summary = { source, discovered: 0, queued_changes: 0, skipped_or_incomplete: false, totals: zero() };
    summary.set(source, result);
    const gap = () => { result.skipped_or_incomplete = true; };
    if (source === 'cc-switch') {
      seenFiles.add(ccSwitchCheckpoint);
      const found = readCcSwitch(home, local.salt, occurrenceLimit, readValue<CcSwitchState>(previousFile.get(ccSwitchCheckpoint)));
      if (!found) { ccSwitchUnavailable = true; gap(); continue; }
      if (found.gap) gap();
      if (found.cursor) fileStates.set(ccSwitchCheckpoint, found.cursor);
      found.rows.forEach(accept);
      continue;
    }
    const root = logRoot(home, source);
    const quotaOnly = ccSwitchEnabled && source === 'codex';
    for await (const path of discover(root, source, gap)) {
      const pathHash = sha256(path);
      const id = sha256(`${source}:${pathHash}`);
      seenFiles.add(id);
      try {
        const { file, size, identity } = await openLog(root, path, source);
        try {
          if (source === 'claude-cage') {
            const snapshot = cage(await readSnapshot(file, size), local.salt, gap);
            if (Date.parse(snapshot.revision) > occurrenceLimit || snapshot.events.some(row => Date.parse(row.at) > occurrenceLimit)) {
              gap();
            } else snapshot.events.forEach(accept);
            continue;
          }
          const old = readValue<LogState>(previousFile.get(id));
          const resume = old && old.identity === identity && old.offset <= size && old.anchor === await fingerprint(file, old.offset);
          // Replay pre-upgrade Codex checkpoints once to recover weekly quota-only records.
          const hasQuotaCheckpoint = source !== 'codex' || old?.weeklyQuota !== undefined;
          let offset = resume && hasQuotaCheckpoint ? old.offset : 0;
          let lines = resume && hasQuotaCheckpoint ? old.lines : 0;
          let fileGap = resume ? old.gap : Boolean(old);
          const context = resume && hasQuotaCheckpoint ? old.context : blankCodex();
          let weeklyQuota = old?.weeklyQuota ?? null;
          const rows: Observation[] = [];
          for await (const part of completeLines(file, offset, size)) {
            if (part.line === null) fileGap = true;
            else if (part.line.trim()) {
              try {
                const raw = object(JSON.parse(part.line));
                if (!raw) throw new Error('invalid_log_line');
                const location = { pathHash, salt: local.salt, offset: part.offset, lineNumber: lines + 1 };
                // A future Codex line must be retried with its previous turn context and cumulative counters.
                const quota = source === 'codex' ? codexWeeklyQuota(raw) : undefined;
                if (quota && quota.source_as_of_utc > utc(occurrenceLimit)) break;
                if (quota && (!weeklyQuota || quota.source_as_of_utc >= weeklyQuota.source_as_of_utc)) weeklyQuota = quota;
                const nextContext = { ...context };
                const row = quotaOnly ? undefined : source === 'codex' ? codex(raw, nextContext, location) :
                  source === 'kimi-code' ? kimi(raw, location) : claude(raw, location);
                if (row && Date.parse(row.at) > occurrenceLimit) break;
                Object.assign(context, nextContext);
                if (row) rows.push(row);
              } catch { fileGap = true; }
            }
            offset = part.next;
            lines++;
          }
          const anchor = await fingerprint(file, offset);
          if (resume && old.anchor !== await fingerprint(file, old.offset)) throw new Error('log_changed_during_read');
          fileStates.set(id, { source, offset, lines, identity, context, anchor, gap: fileGap,
            ...(source === 'codex' ? { weeklyQuota } : {}) });
          if (fileGap || offset < size) gap();
          rows.forEach(accept);
        } finally { await file.close(); }
      } catch { gap(); }
    }
  }
  const savedQuotas = new Map<string, WeeklyQuotaSnapshot>();
  let prevGatewayQuotas: Record<string, WeeklyQuotaSnapshot> = {};
  for (const item of db.prepare('SELECT id,value FROM file_checkpoints').iterate()) {
    if (String(item.id) === QUOTA_MAP_CHECKPOINT) {
      prevGatewayQuotas = readValue<Record<string, WeeklyQuotaSnapshot>>(item) ?? {};
      continue;
    }
    const previous = readValue<FileState>(item);
    if (previous?.source !== 'cc-switch' && previous?.weeklyQuota) savedQuotas.set(String(item.id), previous.weeklyQuota);
    if (seenFiles.has(String(item.id))) continue;
    const source = previous && summary.get(previous.source);
    if (source) source.skipped_or_incomplete = true;
  }

  function stage(row: Observation, old: EventState | undefined) {
    const seq = (BigInt(old?.seq ?? '0') + 1n).toString();
    const projected = project(row, pricing, observation, seq);
    const { priced_at_utc, source_seq, ...stable } = projected;
    const digest = sha256(canonical(stable));
    if (old?.digest !== digest) {
      changes.set(row.id, projected);
      eventStates.set(row.id, { row, seq, digest });
      summary.get(row.source)!.queued_changes++;
    } else if (old && canonical(old.row) !== canonical(row)) {
      eventStates.set(row.id, { ...old, row });
    }
  }

  for (const row of discovered.values()) {
    const result = summary.get(row.source)!;
    result.discovered++;
    for (const meter of meters) result.totals[meter] = String(BigInt(result.totals[meter]) + BigInt(row.amounts[meter]));
    stage(row, readValue<EventState>(previousEvent.get(row.id)));
  }
  const weekly = new Map<Source, WeeklySummary>();
  const from = utc(Date.parse(observation) - 7 * 86_400_000);
  function addToWeek(row: Observation) {
    const week = weekly.get(row.source);
    if (!week || row.at < from || row.at >= observation) return;
    week.event_count++;
    for (const meter of meters) week.totals[meter] = String(BigInt(week.totals[meter]) + BigInt(row.amounts[meter]));
    const { cost_micro_usd } = project(row, pricing, observation, '1');
    if (cost_micro_usd === null) week.unpriced_count++;
    else week.known_cost_micro_usd = String(BigInt(week.known_cost_micro_usd ?? '0') + BigInt(cost_micro_usd));
  }
  if (includeWeekly) {
    for (const status of summary.values()) weekly.set(status.source, { source: status.source, totals: zero(),
      total_tokens: '0', cost_micro_usd: null, known_cost_micro_usd: null, unpriced_count: 0, event_count: 0,
      skipped_or_incomplete: status.skipped_or_incomplete });
    for (const row of discovered.values()) addToWeek(row);
  }
  const reprice = progress(db).pricing_version !== pricing.version;
  if (includeWeekly || reprice) {
    for (const item of db.prepare('SELECT id,value FROM event_checkpoints').iterate()) {
      if (discovered.has(String(item.id))) continue;
      const old = readValue<EventState>(item)!;
      if (reprice && old.row.source !== 'cc-switch') stage(old.row, old);
      if (includeWeekly) addToWeek(old.row);
    }
  }
  for (const week of weekly.values()) {
    week.total_tokens = billable.reduce((count, meter) => count + BigInt(week.totals[meter]), 0n).toString();
    if (week.unpriced_count === 0) week.cost_micro_usd = week.known_cost_micro_usd;
  }
  function latestQuota() {
    let latest: WeeklyQuotaSnapshot | undefined;
    for (const id of [...savedQuotas.keys()].sort()) {
      const quota = savedQuotas.get(id)!;
      if (!latest || quota.source_as_of_utc >= latest.source_as_of_utc) latest = quota;
    }
    return latest;
  }
  const previousQuota = latestQuota();
  for (const [id, file] of fileStates) {
    if (file.source !== 'cc-switch' && file.weeklyQuota) savedQuotas.set(id, file.weeklyQuota);
  }
  const quota = summary.has('codex') ? latestQuota() : undefined;
  const codexQuotaUpdate = quota && canonical(quota) !== canonical(previousQuota) ? quota : undefined;

  const gatewayResult = await readLocalGatewayQuotas(directory, local.salt, observation);
  const nextGatewayQuotas: Record<string, WeeklyQuotaSnapshot> = {};
  const mergedQuotaMap = new Map<string, WeeklyQuotaSnapshot>();
  if (quota) {
    mergedQuotaMap.set(`${quota.provider}|${quota.account_ref}|${quota.pool_id}`, quota);
  }
  for (const gq of gatewayResult.snapshots) {
    const key = `${gq.provider}|${gq.account_ref}|${gq.pool_id}`;
    const existing = nextGatewayQuotas[key];
    if (!existing || gq.source_as_of_utc >= existing.source_as_of_utc) {
      nextGatewayQuotas[key] = gq;
    }
    const mergedExisting = mergedQuotaMap.get(key);
    if (!mergedExisting || gq.source_as_of_utc >= mergedExisting.source_as_of_utc) {
      mergedQuotaMap.set(key, gq);
    }
  }
  const weeklyQuotaUpdates: WeeklyQuotaSnapshot[] = [];
  if (codexQuotaUpdate) weeklyQuotaUpdates.push(codexQuotaUpdate);
  for (const [key, gq] of Object.entries(nextGatewayQuotas)) {
    if (canonical(gq) !== canonical(prevGatewayQuotas[key])) {
      weeklyQuotaUpdates.push(gq);
    }
  }
  const quotas = [...mergedQuotaMap.values()].sort((a, b) =>
    `${a.provider}|${a.account_ref}|${a.pool_id}`.localeCompare(`${b.provider}|${b.account_ref}|${b.pool_id}`));

  return { summary: [...summary.values()], changes, eventStates, fileStates, aliases, pricingVersion: pricing.version,
    weekly: { from, to: observation, days: 7, sources: [...weekly.values()] }, quota, quotas, weeklyQuotaUpdates,
    gatewayCheckpoint: Object.keys(nextGatewayQuotas).length > 0 ? nextGatewayQuotas : undefined,
    gatewayWarnings: gatewayResult.warnings, ccSwitchUnavailable,
    gap: [...summary.values()].some(result => result.skipped_or_incomplete) };
}

export type ScanPlan = Awaited<ReturnType<typeof scan>>;

export function checkpoint(db: DatabaseSync, plan: ScanPlan) {
  const file = db.prepare('INSERT INTO file_checkpoints VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
  const event = db.prepare('INSERT INTO event_checkpoints VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
  const alias = db.prepare('INSERT OR IGNORE INTO duplicate_keys VALUES (?)');
  for (const [id, value] of plan.fileStates) file.run(id, JSON.stringify(value));
  if (plan.gatewayCheckpoint) file.run(QUOTA_MAP_CHECKPOINT, JSON.stringify(plan.gatewayCheckpoint));
  for (const [id, value] of plan.eventStates) event.run(id, JSON.stringify(value));
  for (const id of plan.aliases) alias.run(id);
}
