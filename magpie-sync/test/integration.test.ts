import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { runRelay } from '../../relay/src/cli.ts';
import { digest } from '../../relay/src/contract.ts';
import { openDb } from '../../relay/src/db.ts';
import { createRelayServer } from '../../relay/src/server.ts';
import { runSync } from '../src/cli.ts';
import { home, openLocal, outbox, state } from '../src/state.ts';

const servers: Server[] = [];
const rawName = 'operator-private@example.test';
const prompt = 'PRIVATE-PROMPT-DO-NOT-SEND';
const privatePath = 'D:\\private\\project';
const upstreamKey = 'PRIVATE-UPSTREAM-KEY';
const customModel = 'PRIVATE-model-alias';
const dir = fileURLToPath(new URL('../.test-state/', import.meta.url));
const earlier = '2026-11-26T08:00:00Z', later = '2026-11-26T09:01:01Z';
const feedId = (number: number) => `u_${number.toString(16).padStart(20, '0')}`;
const raw = (event: number, seq: number | string, count: number, stamp = earlier, extra: object = {}) => ({ id: feedId(event), seq,
  t: stamp, provider: 'openai', model: 'gpt-5', providerAccount: rawName, req: customModel, served: 'gpt-5-mini',
  in: count, out: 21, cache_read: 3, cache_write: 11, cache_write_1h: 4, reasoning: 5, cost: 3.5, priced: true,
  prompt, path: privatePath, api_key: upstreamKey, original_ids: { session_id: privatePath }, ...extra });
function page(rows: unknown[], next: string, more = false, deleted: unknown[] = []) {
  return { rows, deleted, next_cursor: next, has_more: more };
}
async function listen(server: Server) {
  servers.push(server);
  return new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { reject(new Error('missing_address')); return; }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}
async function stop() {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })));
}
afterEach(async () => { vi.restoreAllMocks(); await stop(); });
const fixtures = () => { mkdirSync(dir, { recursive: true }); return mkdtempSync(join(dir, 'e2e-')); };
const fixtureProtection = (target: string) => { mkdirSync(target, { recursive: true, mode: 0o700 }); };
function transport(base: string) {
  return async (path: string, token?: string, input?: object) => {
    const reply = await fetch(`${base}${path}`, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(input ? { 'Content-Type': 'application/json' } : {}) }, ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}) });
    return { status: reply.status, data: await reply.json() as Record<string, unknown> };
  };
}
function localServer(clock: () => number = () => Date.parse('2026-11-26T14:00:00Z')) {
  const location = fixtures();
  const env = { RELAY_DB: join(location, 'relay.sqlite') };
  const initial = runRelay(['init'], env, clock()) as { admin_token: string };
  const admin = initial.admin_token;
  const db = openDb(env.RELAY_DB);
  const server = createRelayServer(db, clock);
  const pair = (scope: string, source?: string, options: string[] = []) => (runRelay(['pair', 'create', '--scope', scope,
    ...(source ? ['--source-id', source] : []), ...options], { ...env, RELAY_ADMIN_TOKEN: admin }, clock()) as { pair_code: string }).pair_code;
  return { env, location, server, db, pair, admin };
}
const redeem = (code: string, scope = 'usage:write:self') => ({ pair_code: code, installation_id: randomUUID(), device_label: 'fixture', scope });
function mockMagpie(feed: (cursor: string, limit: number) => unknown | Promise<unknown>) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://mock');
      if (url.pathname !== '/v1/magpie/usage/requests') { res.writeHead(404); res.end(); return; }
      expect(req.headers.authorization).toBeUndefined();
      const result = await feed(url.searchParams.get('cursor') ?? '', Number(url.searchParams.get('limit')));
      const response = result as { status?: number; data?: object };
      res.writeHead(response.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response.data ?? result));
    } catch { res.writeHead(500); res.end(); }
  });
}
const ranges = '?from=2026-11-25T00:00:00Z&to=2026-11-26T14:00:00Z';

test('HTTP credentials are source/workspace/role isolated; pairing is atomic, expirable and revocable', async () => {
  let now = Date.parse('2026-11-26T14:00:00Z');
  const service = localServer(() => now);
  using db = service.db;
  const api = transport(await listen(service.server));
  const code = service.pair('usage:write:self', 'authority-a');
  const two = await Promise.all([api('/v1/pair/redeem', undefined, redeem(code)), api('/v1/pair/redeem', undefined, redeem(code))]);
  expect(two.map(reply => reply.status).sort()).toEqual([201, 401]);
  const deviceA = two.find(reply => reply.status === 201)?.data;
  const tokenA = String(deviceA?.token);
  const competing = service.pair('usage:write:self', 'authority-b', ['--credential-ttl-days', '1']);
  const wrongRole = await api('/v1/pair/redeem', undefined, redeem(competing, 'usage:read'));
  expect(wrongRole.status).toBe(403);
  const deviceB = await api('/v1/pair/redeem', undefined, redeem(competing));
  expect(deviceB.status).toBe(201);
  expect(String(deviceB.data.token)).not.toBe(tokenA);
  expect(() => service.pair('usage:write:self', 'authority-b')).toThrow('source_has_writer');
  expect((await api('/v1/usage/rebuilds', tokenA, { source_id: 'authority-b', expected_active_epoch: null, rebuild_id: 'wrong', replace_staging: false })).status).toBe(403);
  expect((await api('/v1/usage/rebuilds', tokenA, { source_id: 'authority-a', expected_active_epoch: null, rebuild_id: 'wrong', replace_staging: false, workspace_id: 'other' })).status).toBe(400);
  expect((await api('/v1/usage/summary', tokenA)).status).toBe(403);
  expect((await api('/v1/admin/principals', tokenA)).status).toBe(403);
  expect((await api('/v1/pair/codes', tokenA, { scope: 'usage:read' })).status).toBe(403);
  expect((await api('/debug/v1/health', service.admin)).status).toBe(404);
  const read = await api('/v1/pair/redeem', undefined, redeem(service.pair('usage:read'), 'usage:read'));
  expect((await api('/v1/usage/summary', String(read.data.token))).status).toBe(200);
  db.prepare('INSERT INTO workspaces VALUES (?,?)').run('other', '2026-11-26T14:00:00Z');
  db.prepare('INSERT INTO sources(source_id,workspace_id,device_label) VALUES (?,?,?)').run('other-source', 'other', 'other-private');
  expect((await api('/v1/usage/summary', String(read.data.token))).data.sources).not.toContainEqual(expect.objectContaining({ source_id: 'other-source' }));
  expect((await api('/v1/pair/codes', service.admin, { scope: 'usage:write:self', source_id: 'other-source' })).status).toBe(404);
  expect((await api('/v1/admin/allocations', String(read.data.token), {})).status).toBe(403);
  expect((await api('/v1/admin/principals/revoke', service.admin, { principal_id: deviceA?.principal_id })).status).toBe(200);
  expect((await api('/v1/me', tokenA)).status).toBe(401);
  const expiringCode = service.pair('usage:read', undefined, ['--ttl-minutes', '1']);
  now += 60_001;
  expect((await api('/v1/pair/redeem', undefined, redeem(expiringCode, 'usage:read'))).status).toBe(401);
  now += 86_400_000;
  expect((await api('/v1/me', String(deviceB.data.token))).status).toBe(401);
  expect(db.prepare('SELECT token_hash FROM principals WHERE principal_id=?').get(deviceB.data.principal_id as string)?.token_hash).toBe(digest(String(deviceB.data.token)));
});

test('real HTTP: init, lost pair and batch responses, resume, reorder, mirror, privacy, allocation and atomic cursor reset', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-26T14:00:00Z'));
  const service = localServer();
  using database = service.db;
  let drop = '';
  const wire: string[] = [];
  service.server.prependListener('request', (req, res) => {
    if (req.url === '/v1/usage/batches') req.on('data', (chunk: Buffer) => wire.push(chunk.toString()));
    if (req.url === drop) { drop = ''; res.end = () => { res.destroy(); return res; }; }
  });
  const relayOrigin = await listen(service.server);
  const api = transport(relayOrigin);
  const reader = await api('/v1/pair/redeem', undefined, redeem(service.pair('usage:read'), 'usage:read'));
  const token = String(reader.data.token);
  let generation = 1;
  let malformed = true;
  let halfway = false;
  let staleView: unknown;
  const magpie = await listen(mockMagpie(async (cursor, limit) => {
    if (limit === 1 && cursor === 'start' && malformed) return { rows: [] };
    if (limit === 1 && cursor === 'start') return page([raw(1, 1, 5)], 'preflight', true);
    if (generation === 1) {
      if (cursor === 'start') return page([raw(1, 1, 5), raw(2, 2, 100, earlier, { computer: 'mirror-machine' }), raw(9, 2, 1000, earlier, { provider: 'remote-magpie-peer' })], 'cursor-1');
      if (cursor === 'cursor-1') return page([raw(1, '9007199254740993', 13, later), raw(3, 4, 21)], 'cursor-2', true);
      if (cursor === 'cursor-2') return page([raw(1, 1, 5)], 'cursor-3', false, [{ id: feedId(3), seq: 5 }]);
      return page([], cursor);
    }
    if (generation === 2) {
      if (cursor === 'cursor-3') return { status: 410, data: { error: { code: 'cursor_expired', message: prompt } } };
      if (cursor === 'start') return page([raw(5, 1, 42)], 'stage-2', true);
      if (cursor === 'stage-2') {
        halfway = true;
        staleView = (await api(`/v1/usage/summary${ranges}`, token)).data;
        return page([raw(6, 2, 1)], 'live-2');
      }
      return page([], cursor);
    }
    if (cursor === 'live-2') return { status: 400, data: { error: { code: 'cursor_filter_changed', message: prompt } } };
    return page([raw(5, 1, 42), raw(6, 2, 1)], 'live-3');
  }));
  const code = service.pair('usage:write:self', 'primary'), directory = join(service.location, 'collector');
  const cli = (args: string[]) => runSync(args, { directory, protect: fixtureProtection });
  const init = ['init', '--relay', relayOrigin, '--pair-code', code, '--magpie', magpie, '--device-label', 'dev-fixture'];
  await expect(cli(init)).rejects.toThrow('magpie_schema_mismatch');
  malformed = false;
  drop = '/v1/pair/redeem';
  const first = await cli(init);
  expect(first).toMatchObject({ initialized: true, source_id: 'primary' });
  expect(JSON.stringify(first)).not.toContain(code);
  expect(JSON.stringify(first)).toContain('Register-ScheduledTask');
  drop = '/v1/usage/batches';
  await expect(cli(['sync', '--once'])).rejects.toThrow('transport_failed');
  {
    using local = openLocal(directory, false, fixtureProtection);
    expect(outbox(local)).toMatchObject({ cursor: 'cursor-1', final: 1 });
    expect(state(local)).toMatchObject({ cursor: 'cursor-1', active_epoch: null, staging_epoch: 1 });
    expect(dbCount('ingest_batches')).toBe(1);
  }
  const again = await cli(init);
  expect(again).toMatchObject({ initialized: false, principal_id: (first as { principal_id: string }).principal_id });
  const mapped = await cli(['accounts', 'map', rawName, '--alias', 'local-only-label']) as { account_ref: string };
  expect((await cli(['accounts', 'list']))).toMatchObject({ accounts: [{ raw_account: rawName, alias: 'local-only-label', account_ref: mapped.account_ref }] });
  await expect(cli(['sync', '--once'])).resolves.toMatchObject({ caught_up: true, active_epoch: 1 });
  const view = await api(`/v1/usage/summary${ranges}`, token);
  expect(view.status).toBe(200);
  expect(view.data).toMatchObject({ totals: { event_count: '1', input_uncached: '13', cache_write: '11', cache_write_5m: '7',
    cache_write_1h: '4', known_cost_micro_usd: null }, unassigned: [{ account_ref: mapped.account_ref, status: 'unassigned' }],
    sources: [{ active_epoch: 1, coverage_flags: expect.arrayContaining(['unassigned_usage', 'unpriced_usage']) }] });
  expect((await api(`/v1/usage/unassigned${ranges}`, token)).data).toMatchObject({ unassigned: view.data.unassigned });
  expect((await api(`/v1/usage/coverage${ranges}`, token)).data).toMatchObject({ sources: view.data.sources });
  expect(wire[0]).toEqual(wire[1]);
  const entireWire = wire.join('');
  for (const leak of [rawName, prompt, privatePath, customModel, upstreamKey, 'mirror-machine', 'local-only-label', 'original_ids', 'providerAccount']) {
    expect(entireWire).not.toContain(leak);
    expect(JSON.stringify(database.prepare('SELECT event_json FROM usage_events').all())).not.toContain(leak);
  }
  const binding = { subscription_id: 'plan', account_ref: mapped.account_ref, service_kind: 'subscription:openai', effective_from_utc: earlier, effective_to_utc: null };
  expect((await api('/v1/usage/allocations/preview', token, binding)).data).toMatchObject({ changes: [{ transition: 'unassigned->plan' }] });
  expect((await api('/v1/admin/allocations', service.admin, binding)).status).toBe(200);
  expect((await api(`/v1/usage/summary${ranges}`, token)).data).toMatchObject({ unassigned: [], allocated: [{ subscription_id: 'plan' }] });
  expect(await cli(['doctor'])).toMatchObject({ credential_valid: true, magpie: 'ok', outbox_pending: '0' });
  generation++;
  expect(await cli(['sync', '--once'])).toMatchObject({ active_epoch: 2, rebuilds: 1 });
  expect(halfway).toBe(true);
  expect(staleView).toMatchObject({ totals: { input_uncached: '13' }, sources: [{ active_epoch: 1, rebuilding: true,
    coverage_end_utc: (view.data.sources as Record<string, unknown>[])[0]?.coverage_end_utc }] });
  expect((await api(`/v1/usage/summary${ranges}`, token)).data).toMatchObject({ totals: { event_count: '2', input_uncached: '43' },
    sources: [{ active_epoch: 2, rebuilding: false }] });
  generation++;
  await expect(cli(['sync','--once'])).rejects.toThrow('magpie_cursor_scope_changed');
  expect((await api(`/v1/usage/coverage${ranges}`, token)).data).toMatchObject({ sources: [{ active_epoch: 2, sync_issue: 'cursor_scope_changed' }] });
  await expect(cli(['sync','--once'])).rejects.toThrow('magpie_cursor_scope_changed');
  expect(await cli(['sync','--once','--confirm-feed-reset'])).toMatchObject({ active_epoch: 3 });
  expect((await api(`/v1/usage/summary${ranges}`, token)).data).toMatchObject({ totals: { event_count: '2', input_uncached: '43' } });
  await stop();
  function dbCount(table: 'ingest_batches') { return database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n; }
});

test('real Windows ACL or POSIX permissions protect the collector SQLite file and forbid repo state', () => {
  const root = fixtures(), directory = join(root, 'private');
  {
    using db = openLocal(directory, true);
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
  }
  {
    using db = openLocal(directory);
    expect(db.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok');
  }
  expect(() => home({ SUBPULSE_SYNC_HOME: directory })).toThrow('state_directory_inside_repository');
}, 20_000);

test('preserves long JSON integer lexemes and does not send future usage into the ledger', async () => {
  const serverTime = Date.parse('2026-11-26T14:00:00Z');
  vi.spyOn(Date, 'now').mockReturnValue(serverTime + 1_200_000);
  const service = localServer(() => serverTime);
  using db = service.db;
  const relayOrigin = await listen(service.server), api = transport(relayOrigin);
  const reader = await api('/v1/pair/redeem', undefined, redeem(service.pair('usage:read'), 'usage:read'));
  const magpie = await listen(createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://mock');
    const result = url.searchParams.get('cursor') === 'start' ? page([
      raw(1, 'SEQ_FIXTURE', 1, '2026-11-26T14:20:00Z', { in: 'TOKEN_FIXTURE' }),
    ], 'fresh') : page([], 'fresh');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result).replace('"SEQ_FIXTURE"', '9223372036854775807').replace('"TOKEN_FIXTURE"', '9007199254740993'));
  }));
  const directory = join(service.location, 'collector');
  const cli = (args: string[]) => runSync(args, { directory, protect: fixtureProtection });
  await cli(['init', '--relay', relayOrigin, '--magpie', magpie, '--pair-code', service.pair('usage:write:self'), '--device-label', 'clock-fixture']);
  expect(await cli(['sync', '--once'])).toMatchObject({ clock: { suspect: true } });
  expect(await cli(['doctor'])).toMatchObject({ ok: false, clock: { suspect: true }, outbox_pending: '0' });
  const row = db.prepare('SELECT source_seq,event_json,clock_status FROM usage_events').get();
  expect(row).toMatchObject({ source_seq: '9223372036854775807', clock_status: 'suspect_clock' });
  expect(JSON.parse(String(row?.event_json))).toMatchObject({ input_uncached: '9007199254740993' });
  expect((await api(`/v1/usage/summary${ranges}`, String(reader.data.token))).data).toMatchObject({ totals: { event_count: '0' },
    sources: [{ suspect_clock_count: '1', sync_issue: 'clock_skew', coverage_flags: expect.arrayContaining(['known_gap']) }] });
});
