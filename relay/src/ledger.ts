import type { DatabaseSync } from 'node:sqlite';
import type { Principal } from './auth.ts';
import { mySource } from './auth.ts';
import { bad, fail, id, iso, keys, meters, parseBatch, payloadHash, record, tolerance, whole } from './contract.ts';
import type { Batch, Upsert, UsageEvent } from './contract.ts';
import { transaction } from './db.ts';

export type Source = { active_epoch: number | null; staging_epoch: number | null; last_issued_epoch: number; coverage_seq: string | null;
  coverage_digest: string | null; coverage_start_utc: string | null; coverage_end_utc: string | null; coverage_status: string;
  device_label: string; source_id: string; last_success_at_utc: string | null; last_attempt_at_utc: string | null; sync_issue: string | null };
export function sourceFor(db: DatabaseSync, principal: Principal, input: unknown) {
  const source = db.prepare('SELECT * FROM sources WHERE workspace_id=? AND source_id=?')
    .get(principal.workspace_id, mySource(principal, input)) as Source | undefined;
  if (!source) return fail(404, 'source_not_found');
  return source;
}
export function rebuild(db: DatabaseSync, principal: Principal, input: unknown, now: number) {
  const raw = record(input);
  keys(raw, ['source_id', 'expected_active_epoch', 'rebuild_id', 'replace_staging']);
  const rebuildId = id(raw.rebuild_id);
  const expected = raw.expected_active_epoch === null ? null : whole(raw.expected_active_epoch);
  if (typeof raw.replace_staging !== 'boolean') return bad();
  return transaction(db, () => {
    const source = sourceFor(db, principal, raw.source_id);
    const found = db.prepare('SELECT source_epoch,state,base_epoch FROM source_epochs WHERE source_id=? AND rebuild_id=?')
      .get(source.source_id, rebuildId);
    if (found) {
      if (found.base_epoch !== expected || (found.state !== 'active' && found.state !== 'staging')) return fail(409, 'stale_rebuild');
      return { source_epoch: Number(found.source_epoch) };
    }
    if (source.active_epoch !== expected) return fail(409, 'active_epoch_changed');
    if (source.staging_epoch !== null) {
      if (!raw.replace_staging) return fail(409, 'rebuild_in_progress');
      db.prepare(`UPDATE source_epochs SET state='aborted' WHERE source_id=? AND source_epoch=?`).run(source.source_id, source.staging_epoch);
    }
    const epoch = whole(source.last_issued_epoch + 1);
    db.prepare(`INSERT INTO source_epochs(source_id,source_epoch,rebuild_id,base_epoch,state) VALUES (?,?,?,?,'staging')`)
      .run(source.source_id, epoch, rebuildId, expected);
    db.prepare('UPDATE sources SET staging_epoch=?,last_issued_epoch=?,last_attempt_at_utc=? WHERE source_id=?')
      .run(epoch, epoch, iso(now), source.source_id);
    return { source_epoch: epoch };
  });
}
export const issues = ['cursor_scope_changed', 'feed_unavailable', 'clock_skew', 'rebuild_required'] as const;
export function sourceIssue(db: DatabaseSync, principal: Principal, input: unknown, now: number) {
  const raw = record(input);
  keys(raw, ['source_id','expected_active_epoch','issue']);
  const issue = issues.find(value => value === raw.issue);
  if (!issue) return bad();
  return transaction(db, () => {
    const source = sourceFor(db, principal, raw.source_id);
    if (source.active_epoch !== raw.expected_active_epoch) return fail(409, 'active_epoch_changed');
    db.prepare('UPDATE sources SET sync_issue=?,last_attempt_at_utc=? WHERE source_id=?').run(issue, iso(now), source.source_id);
    return { recorded: true };
  });
}
const amounts = [...meters, 'event_count', 'unpriced_count', 'known_cost_count', 'known_cost_micro_usd'] as const;
export type Totals = Record<typeof amounts[number], string>;
export function empty(): Totals { return Object.fromEntries(amounts.map(name => [name, '0'])) as Totals; }
export function sum(totals: Totals, contribution: Totals, sign = 1n) {
  for (const name of amounts) totals[name] = (BigInt(totals[name]) + sign * BigInt(contribution[name])).toString();
}
export function contribution(event: Upsert): Totals {
  return { ...Object.fromEntries(meters.map(name => [name, event[name]])) as Pick<Totals, typeof meters[number]>,
    event_count: '1', unpriced_count: event.cost_micro_usd === null ? '1' : '0', known_cost_count: event.cost_micro_usd === null ? '0' : '1',
    known_cost_micro_usd: event.cost_micro_usd ?? '0' };
}
export function publicTotals(totals: Totals) {
  return { ...totals, cache_write: (BigInt(totals.cache_write_5m) + BigInt(totals.cache_write_1h)).toString(), known_cost_micro_usd: totals.known_cost_count === '0' ? null : totals.known_cost_micro_usd };
}
function bucket(db: DatabaseSync, batch: Batch, event: Upsert, sign: bigint) {
  const values = [batch.source_id, batch.source_epoch, `${event.occurred_at_utc.slice(0, 13)}:00:00.000000000Z`,
    event.provider, event.account_ref ?? '', event.service_kind, event.served_model ?? ''];
  const conditions = 'source_id=? AND source_epoch=? AND bucket_hour_utc=? AND provider=? AND account_ref=? AND service_kind=? AND served_model=?';
  const existing = db.prepare(`SELECT totals_json FROM usage_buckets_derived WHERE ${conditions}`).get(...values);
  const totals = existing ? JSON.parse(String(existing.totals_json)) as Totals : empty();
  sum(totals, contribution(event), sign);
  if (amounts.some(amount => totals[amount].startsWith('-'))) return fail(500, 'bucket_inconsistent');
  if (totals.event_count === '0') db.prepare(`DELETE FROM usage_buckets_derived WHERE ${conditions}`).run(...values);
  else db.prepare(`INSERT INTO usage_buckets_derived VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET totals_json=excluded.totals_json`)
    .run(...values, JSON.stringify(totals));
}
function change(db: DatabaseSync, batch: Batch, event: UsageEvent, now: number) {
  const key = [batch.source_id, batch.source_epoch, event.event_id];
  const eventHash = payloadHash(event);
  const version = db.prepare('SELECT event_hash FROM event_versions WHERE source_id=? AND source_epoch=? AND event_id=? AND source_seq=?')
    .get(...key, event.source_seq);
  if (version) {
    if (version.event_hash !== eventHash) return fail(409, 'event_version_conflict');
    return 'duplicate';
  }
  db.prepare('INSERT INTO event_versions VALUES (?,?,?,?,?)').run(...key, event.source_seq, eventHash);
  const previous = db.prepare('SELECT source_seq,op,event_json,clock_status FROM usage_events WHERE source_id=? AND source_epoch=? AND event_id=?').get(...key);
  if (previous && BigInt(event.source_seq) < BigInt(String(previous.source_seq))) return 'stale';
  if (previous?.op === 'upsert' && previous.clock_status === 'ok') bucket(db, batch, JSON.parse(String(previous.event_json)) as Upsert, -1n);
  const occurred = event.op === 'upsert' ? event.occurred_at_utc : null;
  const suspect = occurred !== null && (occurred > iso(now + tolerance) || occurred > iso(Date.parse(batch.source_as_of_utc) + tolerance));
  db.prepare(`INSERT INTO usage_events VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
    source_seq=excluded.source_seq,op=excluded.op,occurred_at_utc=excluded.occurred_at_utc,source_as_of_utc=excluded.source_as_of_utc,
    received_at_utc=excluded.received_at_utc,clock_status=excluded.clock_status,event_json=excluded.event_json`)
    .run(...key, event.source_seq, event.op, occurred, batch.source_as_of_utc, iso(now), suspect ? 'suspect_clock' : 'ok', JSON.stringify(event));
  if (event.op === 'upsert' && !suspect) bucket(db, batch, event, 1n);
  return suspect ? 'suspect_clock' : 'accepted';
}
function publishCoverage(db: DatabaseSync, source: Source, batch: Batch, now: number, switching: boolean) {
  const coverage = batch.coverage;
  const digest = payloadHash(coverage);
  if (!switching && source.coverage_seq !== null) {
    const delta = BigInt(coverage.coverage_seq) - BigInt(source.coverage_seq);
    if (delta === 0n && digest !== source.coverage_digest) fail(409, 'coverage_version_conflict');
    if (delta <= 0n) return;
  }
  const skew = batch.source_as_of_utc > iso(now + tolerance);
  const start = skew ? (switching ? null : source.coverage_start_utc) : coverage.coverage_start_utc;
  const end = skew ? (switching ? null : source.coverage_end_utc) : coverage.coverage_end_utc;
  db.prepare(`UPDATE sources SET coverage_seq=?,coverage_digest=?,coverage_start_utc=?,coverage_end_utc=?,coverage_status=?,
    sync_issue=?,last_success_at_utc=?,last_attempt_at_utc=? WHERE source_id=?`).run(coverage.coverage_seq, digest, start, end,
    skew || coverage.known_gap ? 'known_gap' : 'observed', skew ? 'clock_skew' : null, iso(now), iso(now), source.source_id);
}
export function ingest(db: DatabaseSync, principal: Principal, input: unknown, now: number) {
  const batch = parseBatch(input);
  return transaction(db, () => {
    const source = sourceFor(db, principal, batch.source_id);
    const epoch = batch.source_epoch;
    if (epoch !== source.active_epoch && epoch !== source.staging_epoch) return fail(409, 'stale_epoch');
    const key = [batch.source_id, epoch, batch.batch_id];
    const replay = db.prepare('SELECT payload_hash,receipt_json FROM ingest_batches WHERE source_id=? AND source_epoch=? AND batch_id=?').get(...key);
    if (replay) {
      if (replay.payload_hash !== batch.payload_hash) return fail(409, 'batch_hash_conflict');
      return JSON.parse(String(replay.receipt_json)) as object;
    }
    const staging = epoch === source.staging_epoch;
    if (staging !== (batch.snapshot !== null) || (!staging && source.staging_epoch !== null)) return fail(409, 'invalid_epoch_write');
    if (batch.snapshot) {
      const next = db.prepare('SELECT next_page FROM source_epochs WHERE source_id=? AND source_epoch=?').get(batch.source_id, epoch);
      if (next?.next_page !== batch.snapshot.page_no) return fail(409, 'snapshot_page_out_of_order');
    }
    const counts = { accepted: 0, stale: 0, duplicate: 0, suspect_clock: 0 };
    for (const event of batch.events) counts[change(db, batch, event, now)]++;
    const activated = batch.snapshot?.final === true;
    if (batch.snapshot) db.prepare('UPDATE source_epochs SET next_page=next_page+1 WHERE source_id=? AND source_epoch=?').run(batch.source_id, epoch);
    if (activated) {
      db.prepare(`UPDATE source_epochs SET state='retired' WHERE source_id=? AND state='active'`).run(batch.source_id);
      db.prepare(`UPDATE source_epochs SET state='active' WHERE source_id=? AND source_epoch=?`).run(batch.source_id, epoch);
      db.prepare('UPDATE sources SET active_epoch=?,staging_epoch=NULL WHERE source_id=?').run(epoch, batch.source_id);
    }
    if (batch.coverage.caught_up) publishCoverage(db, source, batch, now, activated);
    else db.prepare('UPDATE sources SET last_attempt_at_utc=? WHERE source_id=?').run(iso(now), source.source_id);
    if (batch.weekly_quota_snapshots?.length) {
      const latestAllowed = iso(Math.min(now, Date.parse(batch.source_as_of_utc)) + tolerance);
      const upsert = db.prepare(`INSERT INTO weekly_quota_snapshots (workspace_id,provider,account_ref,pool_id,window_minutes,
        used_bps,resets_at_utc,source_as_of_utc,received_at_utc,last_source_id) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(workspace_id,provider,account_ref,pool_id) DO UPDATE SET used_bps=excluded.used_bps,
          resets_at_utc=excluded.resets_at_utc,source_as_of_utc=excluded.source_as_of_utc,
          received_at_utc=excluded.received_at_utc,last_source_id=excluded.last_source_id
        WHERE excluded.source_as_of_utc >= weekly_quota_snapshots.source_as_of_utc`);
      for (const quota of batch.weekly_quota_snapshots) {
        if (quota.source_as_of_utc > latestAllowed) bad();
        upsert.run(principal.workspace_id, quota.provider, quota.account_ref, quota.pool_id, quota.window_minutes, quota.used_bps,
          quota.resets_at_utc, quota.source_as_of_utc, iso(now), source.source_id);
      }
    }
    const receipt = { committed: true, source_id: batch.source_id, source_epoch: epoch, batch_id: batch.batch_id,
      payload_hash: batch.payload_hash, committed_at_utc: iso(now), activated, counts };
    db.prepare('INSERT INTO ingest_batches VALUES (?,?,?,?,?,?)').run(...key, batch.payload_hash, JSON.stringify(receipt), iso(now));
    return receipt;
  });
}
