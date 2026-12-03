import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ccSwitchAvailable } from './ccswitch.ts';
import { logRoot, sourceAvailable } from './logs.ts';
import { assertSafeBatch, beginSnapshot, health, isSecret, maxEvents, origin, redeem, seal, upload, who } from './protocol.ts';
import type { Batch } from './protocol.ts';
import { checkpoint, scan } from './scan.ts';
import type { ScanPlan } from './scan.ts';
import { backlog, config, lease, paired, progress, queued, scanSources, tx } from './state.ts';
import type { Paired } from './state.ts';
import { CollectorError, fail, utc } from './usage.ts';
import type { ServiceKind, Source } from './usage.ts';

type Identity = Awaited<ReturnType<typeof who>>;
const newSecret = () => randomBytes(32).toString('base64url');

function bound(local: Paired, identity: Identity) {
  if (local.source_id !== identity.source_id || local.principal_id !== identity.principal_id ||
      local.workspace_id !== identity.workspace_id) return fail('credential_binding_mismatch');
  return identity;
}

export async function setup(db: DatabaseSync, options: { relay: string; label: string; sources: Source[]; code?: string }) {
  const base = origin(options.relay), sources = JSON.stringify(options.sources);
  if (!options.label || options.label.length > 80 || /[\p{Cc}\p{Cf}]/u.test(options.label)) return fail('invalid_device_label');
  return lease(db, async guard => {
    await health(base);
    const local = tx(db, () => {
      guard();
      const existing = config(db);
      if (existing) {
        if (existing.relay !== base || existing.label !== options.label || existing.sources !== sources)
          return fail('configuration_already_exists');
        return existing;
      }
      if (!isSecret(options.code)) return fail('pair_code_required');
      db.prepare('INSERT INTO configuration VALUES (1,?,?,?,?,?,?,NULL,NULL,NULL)')
        .run(base, options.label, sources, newSecret(), newSecret(), randomUUID());
      return config(db)!;
    });
    let identity: Identity;
    try { identity = await who(local); }
    catch (error) {
      if (local.source_id || !(error instanceof CollectorError) || error.status !== 401) throw error;
      if (!isSecret(options.code)) return fail('pair_code_required');
      try { await redeem(local, options.code, options.label); }
      catch (failure) {
        // A lost redemption response must not lose the one-time code's credential.
        try { await who(local); } catch { throw failure; }
      }
      identity = await who(local);
    }
    tx(db, () => {
      guard();
      if (local.source_id) { bound(paired(db), identity); return; }
      if (identity.active_epoch !== null || identity.staging_epoch !== null) return fail('relay_source_already_has_history');
      db.prepare('UPDATE configuration SET source_id=?,principal_id=?,workspace_id=? WHERE singleton=1')
        .run(identity.source_id, identity.principal_id, identity.workspace_id);
      db.prepare('INSERT INTO progress(singleton,rebuild_id) VALUES (1,?)').run(randomUUID());
    });
    return { initialized: local.source_id === null, source_id: identity.source_id, scope: 'usage:write:self',
      expires_at_utc: identity.expires_at_utc, sources: options.sources, clock: identity.clock };
  });
}

function enqueue(db: DatabaseSync, local: Paired, plan: ScanPlan, observation: string, guard: () => void) {
  return tx(db, () => {
    guard();
    if (queued(db)) return fail('outbox_not_drained');
    const state = progress(db);
    const source_epoch = state.staging_epoch ?? state.active_epoch ?? fail('epoch_missing');
    const coverage_seq = (BigInt(state.coverage_seq) + 1n).toString();
    const coverage_start_utc = state.coverage_start_utc ?? observation;
    const coverage_end_utc = state.coverage_end_utc && state.coverage_end_utc > observation ? state.coverage_end_utc : observation;
    const known_gap = plan.gap;
    const staging = state.staging_epoch !== null;
    const events = [...plan.changes.values()];
    const pages = Math.max(1, Math.ceil(events.length / maxEvents));
    const insert = db.prepare('INSERT INTO outbox VALUES (?,?)');
    for (let page = 0; page < pages; page++) {
      const final = page === pages - 1;
      const batch = seal({ source_id: local.source_id, source_epoch, batch_id: randomUUID(), source_as_of_utc: coverage_end_utc,
        events: events.slice(page * maxEvents, (page + 1) * maxEvents),
        ...(final && plan.weeklyQuotaUpdates.length ? { weekly_quota_snapshots: plan.weeklyQuotaUpdates } : {}), coverage: { coverage_seq,
          coverage_start_utc: final ? coverage_start_utc : null, coverage_end_utc: final ? coverage_end_utc : null,
          known_gap, caught_up: final }, ...(staging ? { snapshot: { page_no: page, final } } : {}) });
      assertSafeBatch(batch, local.source_id);
      insert.run(batch.batch_id, JSON.stringify(batch));
    }
    checkpoint(db, plan);
    db.prepare('UPDATE progress SET coverage_seq=?,coverage_start_utc=?,coverage_end_utc=?,pricing_version=?,known_gap=? WHERE singleton=1')
      .run(coverage_seq, coverage_start_utc, coverage_end_utc, plan.pricingVersion, Number(known_gap));
    return pages;
  });
}

async function drain(db: DatabaseSync, local: Paired, guard: () => void) {
  let batches = 0;
  for (;;) {
    const waiting = queued(db);
    if (!waiting) return batches;
    guard();
    const value: unknown = JSON.parse(waiting.body);
    assertSafeBatch(value, local.source_id);
    if (value.batch_id !== waiting.id) return fail('outbox_batch_mismatch');
    await upload(local, local.source_id, value);
    tx(db, () => {
      guard();
      if (!db.prepare('DELETE FROM outbox WHERE id=? AND body=?').run(waiting.id, waiting.body).changes) return fail('outbox_changed');
      if (value.snapshot?.final) db.prepare('UPDATE progress SET active_epoch=?,staging_epoch=NULL WHERE singleton=1')
        .run(value.source_epoch);
    });
    batches++;
  }
}

export async function sync(db: DatabaseSync, directory: string, home: string, switchTo?: Source[]) {
  return lease(db, async guard => {
    let local = paired(db);
    let identity = bound(local, await who(local));
    if (identity.clock.suspect) return fail('clock_skew');
    const replayed_batches = await drain(db, local, guard);
    if (replayed_batches) identity = bound(local, await who(local));
    if (identity.clock.suspect) return fail('clock_skew');
    let current = progress(db);
    if (current.active_epoch !== identity.active_epoch ||
        (current.staging_epoch !== null && current.staging_epoch !== identity.staging_epoch) ||
        (current.active_epoch !== null && current.staging_epoch === null && identity.staging_epoch !== null &&
          !current.pending_sources)) return fail('remote_epoch_diverged');
    if (switchTo) {
      const target = JSON.stringify(switchTo);
      if (current.pending_sources && current.pending_sources !== target) return fail('source_switch_in_progress');
      if (!current.pending_sources && target !== local.sources) {
        if (current.staging_epoch !== null || identity.staging_epoch !== null) return fail('source_switch_in_progress');
        // Keep the intent and idempotency key durable before requesting a remote epoch.
        tx(db, () => {
          guard();
          db.prepare('UPDATE progress SET pending_sources=?,rebuild_id=? WHERE singleton=1').run(target, randomUUID());
        });
        current = progress(db);
      }
    }
    const target = current.pending_sources;
    if (current.staging_epoch === null && (current.active_epoch === null || target)) {
      guard();
      const staging = await beginSnapshot(local, local.source_id, current.rebuild_id, current.active_epoch);
      if (identity.staging_epoch !== null && staging !== identity.staging_epoch) return fail('remote_epoch_diverged');
      tx(db, () => {
        guard();
        if (target) {
          db.prepare('UPDATE configuration SET sources=? WHERE singleton=1').run(target);
          db.exec('DELETE FROM file_checkpoints; DELETE FROM event_checkpoints; DELETE FROM duplicate_keys;');
        }
        db.prepare(`UPDATE progress SET staging_epoch=?,pending_sources=NULL,coverage_seq='0',coverage_start_utc=NULL,
          coverage_end_utc=NULL,pricing_version='' WHERE singleton=1`).run(staging);
      });
      local = paired(db);
      current = progress(db);
    }
    const observation = utc(Date.now() + identity.clock.offset_ms);
    const plan = await scan(db, local, directory, home, observation);
    if (current.staging_epoch !== null && plan.ccSwitchUnavailable) {
      return { ok: false, caught_up: false, known_gap: true, active_epoch: current.active_epoch, staging_epoch: current.staging_epoch,
        batches: 0, replayed_batches, events: 0, sources: plan.summary };
    }
    const batches = enqueue(db, local, plan, observation, guard);
    await drain(db, local, guard);
    return { caught_up: true, known_gap: Boolean(progress(db).known_gap), active_epoch: progress(db).active_epoch,
      batches, replayed_batches, events: plan.changes.size, sources: plan.summary };
  });
}

export async function preview(db: DatabaseSync, directory: string, home: string) {
  const local = paired(db);
  db.exec('BEGIN');
  try {
    const plan = await scan(db, local, directory, home, utc(Date.now()), true);
    const waiting = queued(db);
    let first: Batch | undefined;
    if (waiting) {
      const value: unknown = JSON.parse(waiting.body);
      assertSafeBatch(value, local.source_id);
      first = value;
    }
    const pending = new Map<ServiceKind, number>();
    const samples = [];
    for (const row of plan.changes.values()) {
      const count = pending.get(row.service_kind) ?? 0;
      if (count < 2) samples.push(row);
      pending.set(row.service_kind, count + 1);
    }
    return { dry_run: true, sources: plan.summary, weekly_usage: plan.weekly,
      weekly_quota_snapshots: plan.quotas, ...(plan.gatewayWarnings.length ? { gateway_warnings: plan.gatewayWarnings } : {}),
      pending_batches: backlog(db), pending_event_samples: first?.events.slice(0, 2) ?? [],
      event_samples: samples };
  } finally { db.exec('ROLLBACK'); }
}

export async function doctor(db: DatabaseSync, home: string) {
  const local = paired(db), state = progress(db);
  const [paths, relay, identity] = await Promise.all([
    Promise.all(scanSources(local).map(async source => ({
      source, available: source === 'cc-switch' ? ccSwitchAvailable(home) : await sourceAvailable(logRoot(home, source), source),
    }))),
    health(local.relay).then(clock => ({ reachable: true, clock }), () => ({ reachable: false, clock: null })),
    who(local).then(remote => bound(local, remote)).catch(() => null),
  ]);
  const clock = identity?.clock ?? relay.clock;
  return { ok: paths.every(path => path.available) && relay.reachable && identity !== null && clock?.suspect === false,
    sources: paths, relay_reachable: relay.reachable, credential_valid: identity !== null, expires_at_utc: identity?.expires_at_utc ?? null,
    clock, outbox_batches: backlog(db), active_epoch: state.active_epoch, remote_active_epoch: identity?.active_epoch ?? null,
    remote_staging_epoch: identity?.staging_epoch ?? null, known_gap: Boolean(state.known_gap) };
}
