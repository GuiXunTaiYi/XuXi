import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { page, project } from './magpie.ts';
import type { Page } from './magpie.ts';
import { canonical, epoch, health, invalid, origin, relay, sha256, string, SyncError, utc, who } from './protocol.ts';
import { account, config, lease, outbox, paired, state, tx } from './state.ts';
import type { Outbox } from './state.ts';

const newSecret = () => randomBytes(32).toString('base64url');
const safeLabel = (value: string) => string(value, 80);
type Identity = Awaited<ReturnType<typeof who>>;
type Local = ReturnType<typeof paired>;

export async function setup(db: DatabaseSync, args: { relay: string; magpie: string; deviceLabel: string; code?: string }) {
  const relayOrigin = origin(args.relay), magpie = origin(args.magpie), label = safeLabel(args.deviceLabel);
  const original = config(db);
  const same = (current: NonNullable<typeof original>) => current.relay === relayOrigin && current.magpie === magpie && current.label === label;
  if (original && !same(original)) return invalid('configuration_already_exists');
  await health(relayOrigin);
  await page(magpie, 'start', true);
  const local = tx(db, () => {
    const current = config(db);
    if (current) return same(current) ? current : invalid('configuration_already_exists');
    if (!args.code || !/^[a-zA-Z0-9_-]{43}$/.test(args.code)) return invalid('pair_code_required');
    db.prepare('INSERT INTO configuration(singleton,relay,magpie,label,token,salt,installation_id) VALUES (1,?,?,?,?,?,?)')
      .run(relayOrigin, magpie, label, newSecret(), newSecret(), randomUUID());
    return config(db) ?? invalid();
  });
  const verify = () => who(local.relay, local.token, local.installation_id);
  let remote: Identity;
  try { remote = await verify(); }
  catch (error) {
    if (local.source_id || !(error instanceof SyncError) || error.status !== 401) throw error;
    if (!args.code || !/^[a-zA-Z0-9_-]{43}$/.test(args.code)) return invalid('pair_code_required');
    try {
      await relay(local.relay, '/v1/pair/redeem', undefined, { pair_code: args.code, scope: 'usage:write:self',
        device_label: label, installation_id: local.installation_id, token_hash: sha256(local.token) });
    } catch (failure) {
      try { remote = await verify(); } catch { throw failure; }
      return finish(remote);
    }
    remote = await verify();
  }
  return finish(remote);

  function finish(identity: Identity) {
    return tx(db, () => {
      const current = config(db);
      if (!current || current.installation_id !== local.installation_id) return invalid('configuration_changed');
      if (current.source_id !== null && (current.source_id !== identity.source_id || current.principal_id !== identity.principal_id ||
          current.workspace_id !== identity.workspace_id)) return invalid('credential_binding_mismatch');
      db.prepare('UPDATE configuration SET source_id=?,principal_id=?,workspace_id=? WHERE singleton=1')
        .run(identity.source_id, identity.principal_id, identity.workspace_id);
      db.prepare('INSERT OR IGNORE INTO sync_state(singleton,active_epoch) VALUES (1,?)').run(identity.active_epoch);
      return { initialized: current.source_id === null, source_id: identity.source_id, principal_id: identity.principal_id,
        expires_at_utc: identity.expires_at_utc, clock: identity.clock };
    });
  }
}
function bound(local: Local, identity: Identity) {
  if (local.source_id !== identity.source_id || local.principal_id !== identity.principal_id || local.workspace_id !== identity.workspace_id)
    invalid('credential_binding_mismatch');
  return identity;
}
async function flush(db: DatabaseSync, local: Local, waiting: Outbox, guard: () => void) {
  const result = await relay(local.relay, '/v1/usage/batches', local.token, JSON.parse(waiting.body) as object);
  const ack = result.data;
  if (ack.committed !== true || ack.source_id !== local.source_id || ack.source_epoch !== waiting.source_epoch ||
      ack.batch_id !== waiting.batch_id || ack.payload_hash !== waiting.payload_hash || ack.activated !== Boolean(waiting.final))
    return invalid('invalid_commit_receipt');
  tx(db, () => {
    guard();
    if (!db.prepare('DELETE FROM outbox WHERE batch_id=? AND payload_hash=?').run(waiting.batch_id, waiting.payload_hash).changes)
      return invalid('outbox_changed');
    if (waiting.final) db.prepare(`UPDATE sync_state SET active_epoch=?,staging_epoch=NULL,rebuild_id=NULL,replace_staging=0,page_no=0
      WHERE singleton=1`).run(waiting.source_epoch);
  });
}
function scheduleRebuild(db: DatabaseSync, guard: () => void, replace: boolean) {
  tx(db, () => {
    guard();
    if (outbox(db)) return invalid('outbox_not_drained');
    db.prepare(`UPDATE sync_state SET rebuild_id=?,replace_staging=?,staging_epoch=NULL,cursor='start',page_no=0,
      coverage_seq='0',coverage_start_utc=NULL,paused=NULL WHERE singleton=1`).run(randomUUID(), Number(replace));
  });
}
async function startRebuild(db: DatabaseSync, local: Local, guard: () => void) {
  const current = state(db);
  const response = await relay(local.relay, '/v1/usage/rebuilds', local.token, { source_id: local.source_id,
    expected_active_epoch: current.active_epoch, rebuild_id: current.rebuild_id, replace_staging: Boolean(current.replace_staging) });
  const staging = epoch(response.data.source_epoch) ?? invalid();
  tx(db, () => {
    guard();
    db.prepare('UPDATE sync_state SET staging_epoch=? WHERE singleton=1').run(staging);
  });
}
function queue(db: DatabaseSync, local: Local, snapshot: Page, observation: string, suspect: boolean, guard: () => void) {
  return tx(db, () => {
    guard();
    if (outbox(db)) return invalid('outbox_not_drained');
    const current = state(db);
    const events = project(snapshot, local.salt, name => account(db, name).account_ref);
    const coverage_seq = (BigInt(current.coverage_seq) + 1n).toString();
    const coverageUncertain = suspect || (current.coverage_start_utc !== null && observation < current.coverage_start_utc);
    const coverageStart = coverageUncertain ? null : current.coverage_start_utc ?? (!snapshot.more ? observation : null);
    const payload = { source_id: local.source_id, source_epoch: current.staging_epoch ?? current.active_epoch ?? invalid('epoch_missing'),
      batch_id: randomUUID(), source_as_of_utc: observation, events,
      coverage: { coverage_seq, coverage_start_utc: snapshot.more || coverageUncertain ? null : coverageStart,
        coverage_end_utc: snapshot.more || coverageUncertain ? null : observation, known_gap: coverageUncertain, caught_up: !snapshot.more },
      ...(current.staging_epoch !== null ? { snapshot: { page_no: current.page_no, final: !snapshot.more } } : {}) };
    const payload_hash = sha256(canonical(payload));
    const queued = { body: JSON.stringify({ ...payload, payload_hash }), batch_id: payload.batch_id,
      source_epoch: payload.source_epoch, payload_hash, final: Number(current.staging_epoch !== null && !snapshot.more), cursor: snapshot.next };
    db.prepare('INSERT INTO outbox VALUES (?,?,?,?,?,?)').run(queued.batch_id, queued.source_epoch, queued.payload_hash, queued.body, queued.final, queued.cursor);
    db.prepare('UPDATE sync_state SET cursor=?,page_no=page_no+?,coverage_seq=?,coverage_start_utc=? WHERE singleton=1')
      .run(snapshot.next, Number(current.staging_epoch !== null), coverage_seq, coverageStart);
    return queued;
  });
}
async function reportIssue(local: Local, active: number | null, issue: string) {
  try { await relay(local.relay, '/v1/usage/source-status', local.token,
    { source_id: local.source_id, expected_active_epoch: active, issue }); }
  catch { return false; }
  return true;
}
export async function syncOnce(db: DatabaseSync, confirmReset = false) {
  return lease(db, async guard => {
    const local = paired(db);
    let pages = 0, rebuilds = 0;
    let observedAt = performance.now();
    let identity = bound(local, await who(local.relay, local.token, local.installation_id));
    const waiting = outbox(db);
    if (waiting) {
      await flush(db, local, waiting, guard);
      observedAt = performance.now();
      identity = bound(local, await who(local.relay, local.token, local.installation_id));
    }
    let current = state(db);
    if (current.active_epoch !== identity.active_epoch || (current.staging_epoch !== null && current.staging_epoch !== identity.staging_epoch))
      return invalid('remote_epoch_diverged');
    if (current.paused && !confirmReset) return invalid('magpie_cursor_scope_changed');
    if (confirmReset && !current.paused) return invalid('no_feed_reset_to_confirm');
    if (current.paused || !current.cursor) scheduleRebuild(db, guard, identity.staging_epoch !== null);
    for (let iteration = 0; iteration < 200; iteration++) {
      current = state(db);
      if (current.rebuild_id && current.staging_epoch === null) await startRebuild(db, local, guard);
      const cursor = state(db).cursor ?? invalid('cursor_missing');
      let snapshot: Page;
      try { snapshot = await page(local.magpie, cursor); }
      catch (error) {
        if (error instanceof SyncError && error.status === 410 && cursor !== 'start' && rebuilds < 2) {
          rebuilds++;
          scheduleRebuild(db, guard, state(db).staging_epoch !== null);
          continue;
        }
        if (error instanceof SyncError && error.message === 'magpie_cursor_scope_changed') {
          tx(db, () => { guard(); db.prepare(`UPDATE sync_state SET paused='cursor_scope_changed' WHERE singleton=1`).run(); });
          await reportIssue(local, state(db).active_epoch, 'cursor_scope_changed');
        } else await reportIssue(local, state(db).active_epoch, 'feed_unavailable');
        throw error;
      }
      const observation = utc(identity.serverTime + performance.now() - observedAt);
      await flush(db, local, queue(db, local, snapshot, observation, identity.clock.suspect, guard), guard);
      pages++;
      if (!snapshot.more) {
        if (identity.clock.suspect) await reportIssue(local, state(db).active_epoch, 'clock_skew');
        return { caught_up: true, pages, rebuilds, active_epoch: state(db).active_epoch, clock: identity.clock };
      }
    }
    return { caught_up: false, pages, rebuilds, active_epoch: state(db).active_epoch, clock: identity.clock };
  });
}
export async function doctor(db: DatabaseSync) {
  const local = paired(db), localState = state(db);
  const [feed, relayCheck] = await Promise.allSettled([page(local.magpie, localState.cursor ?? 'start', true),
    who(local.relay, local.token, local.installation_id).then(value => bound(local, value))]);
  const code = (reason: unknown) => reason instanceof SyncError ? reason.message : 'diagnostic_failed';
  const count = db.prepare('SELECT count(*) AS count FROM outbox').get()?.count;
  const clock = relayCheck.status === 'fulfilled' ? relayCheck.value.clock : null;
  const pending = outbox(db);
  const epochConsistent = relayCheck.status === 'fulfilled' && (localState.active_epoch === relayCheck.value.active_epoch ||
    Boolean(pending?.final && pending.source_epoch === relayCheck.value.active_epoch));
  return { ok: feed.status === 'fulfilled' && relayCheck.status === 'fulfilled' && !clock?.suspect && !localState.paused && epochConsistent,
    magpie: feed.status === 'fulfilled' ? 'ok' : code(feed.reason), relay: relayCheck.status === 'fulfilled' ? 'ok' : code(relayCheck.reason),
    credential_valid: relayCheck.status === 'fulfilled', expires_at_utc: relayCheck.status === 'fulfilled' ? relayCheck.value.expires_at_utc : null,
    clock, epoch_consistent: epochConsistent, outbox_pending: String(count), paused: localState.paused, rebuilding: localState.rebuild_id !== null };
}
