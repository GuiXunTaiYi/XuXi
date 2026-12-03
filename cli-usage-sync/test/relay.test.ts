import { once } from 'node:events';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { authenticate, createPair, redeem } from '../../relay/src/auth.ts';
import { parseBatch, payloadHash } from '../../relay/src/contract.ts';
import { initialize, openDb } from '../../relay/src/db.ts';
import { createRelayServer } from '../../relay/src/server.ts';
import { runCli } from '../src/cli.ts';
import { ccSwitchCheckpoint } from '../src/ccswitch.ts';
import { daemon } from '../src/daemon.ts';
import { assertSafeBatch, seal } from '../src/protocol.ts';
import type { Batch } from '../src/protocol.ts';
import { openLocal, secureDir, stateDirectory } from '../src/state.ts';
import { sha256, utc } from '../src/usage.ts';
import { append, cageFixture, claudeFixture, jsonl, kimiFixture, later, poison, poisonData, quotaFixture, sandbox, token, turn, write } from './fixtures.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const commands = { scan: ['scan', '--dry-run'], sync: ['sync', '--once'], doctor: ['doctor'] };
const switchToCc = ['switch-sources', '--sources', 'cc-switch,claude-cage'];

async function fixture() {
  const root = sandbox(); cleanups.push(root.cleanup);
  const db = openDb(':memory:', true); cleanups.push(() => db.close());
  let skew = 0;
  const clock = () => Date.now() + skew;
  const first = initialize(db, clock());
  const admin = authenticate(db, `Bearer ${first.admin_token}`, clock());
  const server = createRelayServer(db, clock);
  const requests: { path: string; body: string }[] = [];
  let drop: ((path: string, body: string) => boolean) | undefined;
  server.prependListener('request', (req, res) => {
    const record = { path: req.url!, body: '' };
    requests.push(record);
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => { parts.push(part); });
    req.on('end', () => { record.body = Buffer.concat(parts).toString('utf8'); });
    const end = res.end.bind(res);
    res.end = ((...args: Parameters<typeof res.end>) => {
      if (drop?.(record.path, record.body)) {
        drop = undefined;
        res.destroy();
        return res;
      }
      return end(...args);
    }) as typeof res.end;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = (args: string[]) => runCli(args, root);
  const init = (sources = 'claude-cage,codex,kimi-code,claude-code') => {
    const code = createPair(db, admin, { scope: 'usage:write:self' }, clock()).pair_code;
    return run(['init', '--relay', url, '--pair-code', code, '--device-label', 'Fixture Desktop', '--sources', sources]);
  };
  const read = async (path: string, body?: object) => {
    const pair = createPair(db, admin, { scope: 'usage:read' }, clock());
    const reader = redeem(db, { pair_code: pair.pair_code, scope: 'usage:read',
      installation_id: crypto.randomUUID(), device_label: 'Fixture Reader' }, clock());
    const response = await fetch(url + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: `Bearer ${reader.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    });
    expect(response.status).toBe(200);
    return await response.json();
  };
  const uploads = () => requests.filter(item => item.path === '/v1/usage/batches').map(item => item.body);
  const cages = join(root.home, '.claude-cage', 'token-usage.json');
  const codices = join(root.home, '.codex', 'sessions', '2025', 'replay.jsonl');
  const kimis = join(root.home, '.kimi-code', 'sessions', 'nested', 'wire.jsonl');
  const claudes = join(root.home, '.claude', 'projects', 'one', 'session.jsonl');
  return { root, db, run, init, read, uploads, requests, cages, codices, kimis, claudes,
    setSkew: (value: number) => { skew = value; },
    dropResponseIf: (matcher: NonNullable<typeof drop>) => { drop = matcher; } };
}

function ccWriter(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE proxy_request_logs (
      request_id TEXT PRIMARY KEY, app_type TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
      cache_read_tokens INTEGER, cache_creation_tokens INTEGER, input_token_semantics INTEGER, total_cost_usd TEXT, created_at INTEGER
    );
    CREATE INDEX usage_time ON proxy_request_logs(created_at, request_id);`);
  return db;
}

const insertCc = (db: DatabaseSync) => db.prepare('INSERT INTO proxy_request_logs VALUES (?,?,?,?,?,?,?,?,?,?)');
const ccPath = (home: string) => join(home, '.cc-switch', 'cc-switch.db');
const submitted = (app: Awaited<ReturnType<typeof fixture>>) => app.uploads().map(raw => JSON.parse(raw) as Batch);

async function testGateway(directory: string, at: string, resets: string) {
  const gateway = createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify([{ provider: 'kimi', readAt: at, windows: [{ window: '7d', remaining_percent: 72.5, resetsAt: resets }] }]));
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  cleanups.push(() => new Promise<void>((done, reject) => {
    gateway.close(error => error ? reject(error) : done());
    gateway.closeAllConnections();
  }));
  const url = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  write(join(directory, 'gateways.json'), JSON.stringify({ gateways: [{ kind: 'magpie', name: 'fixture', url }] }));
}

test('Relay wakes the real desktop daemon and only acknowledges after the new weekly data is committed', async () => {
  const app = await fixture();
  await app.init('codex');
  write(app.codices, jsonl(turn('gpt-5'), token(1, true, 38, new Date(Date.now() - 60_000).toISOString())));
  const stop = new AbortController();
  const running = daemon(app.root.directory, app.root.home, 30 * 60_000, stop.signal);
  try {
    await vi.waitFor(() => expect(app.requests.some(({ path }) => path === '/v1/usage/refresh-wait')).toBe(true));
    expect(app.uploads()).toHaveLength(0);
    const result = await app.read('/v1/usage/refresh', {});
    expect(result).toMatchObject({ status: 'completed', sources: [{ status: 'completed' }] });
    expect(await app.read('/v1/usage/weekly')).toMatchObject({
      sources: [expect.objectContaining({ active_epoch: 1 })],
    });
    expect(app.uploads().length).toBeGreaterThan(0);
    expect(app.requests.findIndex(({ path }) => path === '/v1/usage/refresh-complete'))
      .toBeGreaterThan(app.requests.findLastIndex(({ path }) => path === '/v1/usage/batches'));
  } finally {
    stop.abort();
    await running;
  }
}, 12_000);

test('Relay accepts four adapters, preview stays offline and private, and daily Cage upserts converge', async () => {
  const app = await fixture();
  const next = JSON.stringify(token(4, false, 72, later));
  write(app.cages, JSON.stringify(cageFixture()));
  write(app.codices, jsonl(turn('gpt-5'), token(1, true, 38), token(2, true, 38), { type: 'user_message', ...poisonData },
    turn(poison[0], 'turn-next')) + next.slice(0, -4));
  write(app.kimis, jsonl(kimiFixture(poison[1])));
  write(app.claudes, jsonl(claudeFixture(), claudeFixture(), { message: { content: poisonData } }));
  write(join(app.root.home, '.claude', 'projects', 'two', 'session.jsonl'), jsonl(claudeFixture()));
  const status = await app.init();
  expect(status).toMatchObject({ initialized: true, scope: 'usage:write:self' });
  if (!('schedule' in status) || !status.schedule) throw new Error('schedule_missing');
  expect(status.schedule.windows_schtasks_powershell).toContain('schtasks.exe /Create /F /TN SubPulse-CLI-Usage');
  expect(status.schedule.linux_systemd_enable).toContain('enable --now subpulse-cli-usage.service');
  const localDb = join(app.root.directory, 'sync.sqlite');
  const before = readFileSync(localDb);
  const requestCount = app.requests.length;
  const dry = await app.run(commands.scan);
  const secondDry = await app.run(commands.scan);
  expect(app.requests).toHaveLength(requestCount);
  expect(readFileSync(localDb)).toEqual(before);
  expect(dry).toMatchObject({ dry_run: true, sources: expect.arrayContaining([
    { source: 'codex', discovered: 1, queued_changes: 1, skipped_or_incomplete: true,
      totals: expect.objectContaining({ input_uncached: '12', output_tokens: '6' }) },
  ]), event_samples: expect.arrayContaining([
    expect.objectContaining({ service_kind: 'claude-cage', pricing_status: 'unpriced', cost_micro_usd: null }),
    expect.objectContaining({ service_kind: 'codex', served_model: 'gpt-5' }),
    expect.objectContaining({ service_kind: 'kimi-code', served_model: expect.stringMatching(/^model_[a-f0-9]{64}$/) }),
    expect.objectContaining({ service_kind: 'claude-code', request_count: '1' }),
  ]) });
  if (!('weekly_usage' in dry) || !('weekly_usage' in secondDry)) throw new Error('weekly_usage_missing');
  expect(secondDry).toEqual({ ...dry, weekly_usage: { ...dry.weekly_usage, from: expect.any(String), to: expect.any(String) } });
  expect(await app.run(commands.sync)).toMatchObject({ events: 4, active_epoch: 1, known_gap: true });
  const originals = new Map([app.cages, app.codices, app.kimis, app.claudes].map(path => [path, readFileSync(path)]));
  expect(await app.run(commands.sync)).toMatchObject({ events: 0, replayed_batches: 0 });
  for (const [path, content] of originals) expect(readFileSync(path)).toEqual(content);
  expect(app.db.prepare('SELECT count(*) AS n FROM usage_events').get()?.n).toBe(4);

  appendFileSync(app.codices, next.slice(-4) + '\n');
  append(app.codices, token(5, false, 72, later));
  write(app.cages, JSON.stringify(cageFixture(17, later)));
  expect(await app.run(commands.sync)).toMatchObject({ events: 2, known_gap: false });
  expect(app.db.prepare('SELECT count(*) AS n FROM usage_events').get()?.n).toBe(5);
  const cageRows = app.db.prepare("SELECT source_seq,event_json FROM usage_events WHERE json_extract(event_json,'$.service_kind')='claude-cage'").all();
  expect(cageRows).toHaveLength(1);
  expect(cageRows[0]?.source_seq).toBe('2');
  expect(JSON.parse(String(cageRows[0]?.event_json))).toMatchObject({ input_uncached: '17', request_count: '2' });
  const bucket = app.db.prepare("SELECT totals_json FROM usage_buckets_derived WHERE served_model='claude-sonnet-4-6'").get();
  expect(JSON.parse(String(bucket?.totals_json))).toMatchObject({ input_uncached: '17', event_count: '1', request_count: '2' });
  const codexRows = app.db.prepare("SELECT event_json FROM usage_events WHERE json_extract(event_json,'$.service_kind')='codex'").all();
  expect(codexRows.map(row => JSON.parse(String(row.event_json)))).toEqual(expect.arrayContaining([
    expect.objectContaining({ served_model: expect.stringMatching(/^model_[a-f0-9]{64}$/), output_tokens: '10', reasoning_tokens: '4' }),
  ]));
  expect(await app.run(commands.doctor)).toMatchObject({ ok: true, credential_valid: true, relay_reachable: true,
    outbox_batches: 0, clock: { suspect: false } });
  const stale = cageFixture(9);
  write(app.cages, JSON.stringify(stale));
  expect(await app.run(commands.sync)).toMatchObject({ events: 0 });

  write(join(app.root.directory, 'pricing.json'), JSON.stringify({ version: 'my-rates', models: { 'claude-sonnet-4-6': {
    input_uncached: '1000000', output_tokens: '1000000', cache_read: '1000000', cache_write_5m: '1000000',
  } } }));
  expect(await app.run(commands.sync)).toMatchObject({ events: 1 });
  const repriced = app.db.prepare("SELECT source_seq,event_json FROM usage_events WHERE json_extract(event_json,'$.service_kind')='claude-cage'").get();
  expect(JSON.parse(String(repriced?.event_json))).toMatchObject({ input_uncached: '17', pricing_status: 'priced', cost_micro_usd: '23' });
  expect(repriced?.source_seq).toBe('3');

  for (const serialized of [JSON.stringify(dry), ...app.uploads()]) {
    for (const value of poison) {
      expect(serialized).not.toContain(value);
      expect(serialized).not.toContain(JSON.stringify(value).slice(1, -1));
    }
    for (const field of ['prompt', 'cwd', 'api_key', 'content', 'email', 'title', 'requestId', 'agentId'])
      expect(serialized).not.toContain(`"${field}":`);
  }
  for (const raw of app.uploads()) expect(parseBatch(JSON.parse(raw)).events.length).toBeLessThanOrEqual(100);
}, 45_000);

test('dry-run and real Relay weekly view include Kimi history and Codex quota-only observations', async () => {
  const app = await fixture();
  const now = Math.floor(Date.now() / 1000) * 1000;
  const day = 86_400_000;
  const at = new Date(now - day).toISOString();
  const reset = (now + 3 * day) / 1000;
  write(app.codices, jsonl(turn(), token(1, true, 30, at), quotaFixture(at, reset),
    quotaFixture(new Date(now - 1000).toISOString(), reset, 91, 300)));
  write(app.kimis, jsonl(kimiFixture('kimi-k2.5', at), kimiFixture('kimi-k2.5', now - 8 * day)));
  await app.init('codex,kimi-code');
  write(join(app.root.directory, 'pricing.json'), JSON.stringify({ version: 'fixture', models: { 'kimi-k2.5': {
    input_uncached: '1000000', output_tokens: '1000000', cache_read: '1000000', cache_write_5m: '1000000',
  } } }));
  const weeklyQuota = {
    provider: 'codex', account_ref: 'codex-unidentified', pool_id: 'codex', window_minutes: 10080, used_bps: 1725,
    source_as_of_utc: at.replace(/Z$/, '000000Z'), resets_at_utc: new Date(reset * 1000).toISOString().replace(/Z$/, '000000Z'),
  };
  const dry = await app.run(commands.scan);
  expect(dry).toMatchObject({ weekly_usage: { sources: [
    { source: 'codex', event_count: 1, total_tokens: '30', cost_micro_usd: null },
    { source: 'kimi-code', event_count: 1, total_tokens: '22', cost_micro_usd: '22' },
  ] }, weekly_quota_snapshots: [weeklyQuota] });
  expect(app.uploads()).toEqual([]);
  app.dropResponseIf((path, body) => path === '/v1/usage/batches' && JSON.parse(body).weekly_quota_snapshots?.length === 1);
  await expect(app.run(commands.sync)).rejects.toThrow('relay_transport_failed');
  expect(await app.run(commands.sync)).toMatchObject({ replayed_batches: 1, events: 0, active_epoch: 1 });
  const [first, replay, idle] = app.uploads();
  expect(first).toBe(replay);
  expect(JSON.parse(first!).weekly_quota_snapshots).toEqual([weeklyQuota]);
  expect(JSON.parse(idle!).weekly_quota_snapshots).toBeUndefined();

  expect(await app.read('/v1/usage/weekly?days=7')).toMatchObject({
    by_provider_model: [
      { provider: 'codex', model: 'gpt-5', totals: { event_count: '1', total_tokens: '30', cost_micro_usd: null } },
      { provider: 'kimi-code', model: 'kimi-k2.5', totals: { event_count: '1', total_tokens: '22', cost_micro_usd: '22' } }
    ],
    sources: [{ totals: { event_count: '2', cost_micro_usd: null, known_cost_micro_usd: '22' } }],
    weekly_quota_snapshots: [{ ...weeklyQuota, stale: false }],
  });
  expect(await app.run(commands.scan)).toMatchObject({ weekly_usage: { sources: [
    { source: 'codex', event_count: 1 }, { source: 'kimi-code', event_count: 1 }
  ] }, weekly_quota_snapshots: [weeklyQuota] });
  for (const raw of [JSON.stringify(dry), ...app.uploads()]) {
    for (const value of poison) expect(raw).not.toContain(value);
    for (const key of ['primary', 'secondary', 'rate_limits', 'email', 'api_key', 'prompt']) expect(raw).not.toContain(`"${key}":`);
  }

  // Emulate an existing v1 collector checkpoint that had already passed the quota-only row.
  {
    using state = openLocal(app.root.directory, 'sync');
    state.exec("UPDATE file_checkpoints SET value=json_remove(value, '$.weeklyQuota') WHERE json_extract(value, '$.source')='codex'");
  }
  app.db.exec('DELETE FROM weekly_quota_snapshots');
  expect(await app.run(commands.sync)).toMatchObject({ events: 0 });
  expect(await app.read('/v1/usage/weekly')).toMatchObject({ weekly_quota_snapshots: [weeklyQuota] });
}, 30_000);

test('recovers one-time pairing and final-page acknowledgement loss without duplicating event totals', async () => {
  const app = await fixture();
  write(app.kimis, jsonl(...Array.from({ length: 105 }, () => kimiFixture())));
  app.dropResponseIf(path => path === '/v1/pair/redeem');
  expect(await app.init('kimi-code')).toMatchObject({ initialized: true });
  expect(app.requests.filter(item => item.path === '/v1/pair/redeem')).toHaveLength(1);
  app.dropResponseIf((path, body) => path === '/v1/usage/batches' && JSON.parse(body).snapshot?.final === true);
  await expect(app.run(commands.sync)).rejects.toThrow('relay_transport_failed');
  const first = app.uploads();
  expect(first.map(raw => JSON.parse(raw).events.length)).toEqual([100, 5]);
  expect(await app.run(commands.doctor)).toMatchObject({ active_epoch: null, remote_active_epoch: 1, outbox_batches: 1 });
  expect(app.db.prepare('SELECT count(*) AS n FROM usage_events').get()?.n).toBe(105);

  // A poisoned persisted body must fail locally even with a recomputed valid protocol hash.
  {
    using state = openLocal(app.root.directory, 'sync');
    const poisoned = JSON.parse(first[1]!);
    const { payload_hash, ...payload } = poisoned;
    poisoned.events[0].served_model = poison[0];
    poisoned.payload_hash = payloadHash(payload);
    state.prepare('UPDATE outbox SET body=?').run(JSON.stringify(poisoned));
  }
  await expect(app.run(commands.sync)).rejects.toThrow('unsafe_batch');
  expect(app.uploads()).toEqual(first);
  {
    using state = openLocal(app.root.directory, 'sync');
    state.prepare('UPDATE outbox SET body=?').run(first[1]!);
  }
  expect(await app.run(commands.sync)).toMatchObject({ events: 0, replayed_batches: 1, active_epoch: 1 });
  expect(app.uploads()[2]).toBe(first[1]);
  expect(app.db.prepare('SELECT count(*) AS n FROM usage_events').get()?.n).toBe(105);
  expect(await app.run(commands.doctor)).toMatchObject({ ok: true, outbox_batches: 0 });
}, 30_000);

test('doctor detects time skew, unavailable sources, and revoked write credentials', async () => {
  const app = await fixture();
  write(app.kimis, jsonl(kimiFixture()));
  await app.init('kimi-code,codex');
  app.setSkew(8 * 60_000);
  const before = app.uploads().length;
  expect(await app.run(commands.doctor)).toMatchObject({ ok: false, relay_reachable: true, credential_valid: true,
    clock: { suspect: true }, sources: expect.arrayContaining([{ source: 'codex', available: false }]) });
  await expect(app.run(commands.sync)).rejects.toThrow('clock_skew');
  expect(app.uploads()).toHaveLength(before);
  app.setSkew(0);
  app.db.exec("UPDATE principals SET revoked_at_utc='2025-03-09T19:00:00.000000000Z' WHERE scope='usage:write:self'");
  expect(await app.run(commands.doctor)).toMatchObject({ ok: false, relay_reachable: true, credential_valid: false });
}, 20_000);

test('reads WAL rows with split meters and fixed-point costs, then deduplicates the watermark overlap', async () => {
  const app = await fixture();
  vi.stubEnv('SUBPULSE_CC_SWITCH_DB', undefined);
  const path = ccPath(app.root.home);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const latest = now - 60_000 + 321;
  write(app.codices, jsonl(turn(), token(1, true, 38, utc(now - 60_000))));
  write(app.kimis, jsonl(kimiFixture('kimi-k2.5', now - 60_000)));
  await app.init('cc-switch,codex,kimi-code');
  write(join(app.root.directory, 'pricing.json'), JSON.stringify({ version: 'fixture', models: { 'gpt-5': {
    input_uncached: '1000000', output_tokens: '1000000', cache_read: '1000000', cache_write_5m: '1000000',
  } } }));
  const disposed: string[] = [];
  const dispose = DatabaseSync.prototype[Symbol.dispose];
  const spy = vi.spyOn(DatabaseSync.prototype, Symbol.dispose).mockImplementation(function (this: DatabaseSync) {
    const location = this.location();
    if (location) disposed.push(resolve(location));
    dispose.call(this);
  });
  try {
    using writer = ccWriter(path);
    const add = insertCc(writer);
    add.run('private-codex-request', 'codex', 'gpt-5', 20, 10, 5, 3, 1, '0.0000095', (now - 180_000) / 1000);
    add.run('private-kimi-request', 'kimi', 'kimi-k2.5', 20, 10, 5, 3, 0, '9007199254740993.123456', (now - 120_000) / 1000);
    add.run('private-agy-request', 'agy', poison[0], 20, 10, 5, 3, 2, '0.000000', latest);
    add.run('private-opencode-request', 'opencode', null, 2, -1, 5, -2, 1, '-0.015', latest);
    add.run('private-dsh-request', 'dsh', '', -2, 0, -1, 0, null, null, (now - 180_000) / 1000);
    add.run('private-zcode-request', 'zcode', 'gpt-5', 9007199254740993n, 10, 5, 3, 2, 'invalid', (now - 180_000) / 1000);
    add.run('private-ignored-request', 'other', 'gpt-5', 100, 100, 100, 100, 1, '10', latest - 100);
    add.run('private-blank-request', '', 'gpt-5', 100, 100, 100, 100, 1, '10', latest - 100);

    expect(await app.run(commands.sync)).toMatchObject({ events: 6, active_epoch: 1, known_gap: false });
    expect(disposed.filter(value => value === resolve(path))).toHaveLength(1);
    const [first] = submitted(app);
    const byService = new Map(first!.events.map(row => [row.service_kind, row]));
    let salt: string;
    {
      using state = openLocal(app.root.directory, 'read');
      salt = String(state.prepare('SELECT salt FROM configuration').get()?.salt);
      expect(JSON.parse(String(state.prepare('SELECT value FROM file_checkpoints WHERE id=?').get(ccSwitchCheckpoint)?.value)))
        .toMatchObject({ last_created_at: latest, last_request_id: 'private-opencode-request' });
    }
    expect(byService.get('codex')).toMatchObject({
      event_id: sha256(`${salt}:ccswitch:private-codex-request`), provider: 'openai', served_model: 'gpt-5',
      input_uncached: '15', output_tokens: '10', cache_read: '5', cache_write_5m: '3', cache_write_1h: '0',
      reasoning_tokens: '0', cost_micro_usd: '10', pricing_status: 'upstream_reported', pricing_version: 'cc-switch-v1',
      occurred_at_utc: utc(now - 180_000), priced_at_utc: utc(now - 180_000),
    });
    expect(byService.get('kimi-code')).toMatchObject({
      provider: 'moonshot', input_uncached: '20', cost_micro_usd: '9007199254740993123456',
    });
    expect(byService.get('agy')).toMatchObject({ provider: 'google', served_model: 'unknown', input_uncached: '20',
      occurred_at_utc: utc(latest) });
    expect(byService.get('opencode')).toMatchObject({ provider: 'opencode', input_uncached: '0', output_tokens: '0', cache_write_5m: '0' });
    expect(byService.get('dsh')).toMatchObject({ provider: 'dsh', input_uncached: '0', cache_read: '0' });
    expect(byService.get('zcode')).toMatchObject({ provider: 'zcode', input_uncached: '9007199254740993' });
    for (const service of ['agy', 'opencode', 'dsh', 'zcode'] as const)
      expect(byService.get(service)).toMatchObject({ pricing_status: 'unpriced', cost_micro_usd: null, pricing_version: null, priced_at_utc: null });
    for (const raw of app.uploads()) {
      expect(raw).not.toContain('private-');
      expect(raw).not.toContain(poison[0]);
    }

    const { payload_hash: _, ...payload } = first!;
    for (const changed of [{ provider: 'anthropic' }, { pricing_version: null }, { priced_at_utc: utc(now) },
      { pricing_status: 'priced' }, { adapter_version: 'cli-usage-v1' }, { reasoning_tokens: '1' }]) {
      const altered = { ...byService.get('codex')!, ...changed } as Batch['events'][number];
      expect(() => assertSafeBatch(seal({ ...payload, events: [altered] }), payload.source_id)).toThrow('unsafe_batch');
    }
    expect(await app.run(commands.sync)).toMatchObject({ events: 0 });
    add.run('private-late-request', 'codex', 'gpt-5', 3, 1, 1, 0, 1, '0.01', latest - 300_000);
    add.run('private-outside-overlap', 'codex', 'gpt-5', 300, 1, 1, 0, 1, '0.01', latest - 300_001);
    add.run('private-a-same-instant', 'dsh', 'gpt-5', 4, 1, -2, 0, 1, '0.0000001', latest);
    writer.prepare('UPDATE proxy_request_logs SET total_cost_usd=? WHERE request_id=?').run('0.000023', 'private-codex-request');
    expect(await app.run(commands.sync)).toMatchObject({ events: 3 });
    expect(submitted(app).at(-1)?.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_id: byService.get('codex')?.event_id, source_seq: '2', cost_micro_usd: '23' }),
      expect.objectContaining({ service_kind: 'dsh', input_uncached: '6', cache_read: '0',
        pricing_status: 'upstream_reported', cost_micro_usd: '0' }),
    ]));
    expect(await app.run(commands.sync)).toMatchObject({ events: 0 });
    expect(await app.run(commands.doctor)).toMatchObject({ ok: true, sources: expect.arrayContaining([{ source: 'cc-switch', available: true }]) });
    expect(writer.prepare('PRAGMA query_only').get()?.query_only).toBe(0);
  } finally { spy.mockRestore(); }
}, 30_000);

test('a source switch keeps the original epoch readable until CC Switch is available and every page is committed', async () => {
  const app = await fixture();
  const rowCount = 24_000;
  const pageCount = 241; // 240 full pages and one final page with the Claude usage snapshot event.
  const path = join(app.root.home, 'fixture-cc-switch.db');
  vi.stubEnv('SUBPULSE_CC_SWITCH_DB', path);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const at = utc(now - 60_000), resets = utc(now + 86_400_000);
  write(app.codices, jsonl(turn(), token(1, true, 38, at), quotaFixture(at, Date.parse(resets) / 1000)));
  write(app.kimis, jsonl(kimiFixture('kimi-k2.5', at)));
  write(app.cages, JSON.stringify(cageFixture()));
  const init = await app.init('claude-cage,codex,kimi-code');
  if (!('source_id' in init)) throw new Error('pairing_source_missing');
  const sourceId = init.source_id;
  await testGateway(app.root.directory, at, resets);
  expect(await app.run(commands.sync)).toMatchObject({ active_epoch: 1, events: 3 });
  append(app.kimis, kimiFixture('kimi-k2.5', now - 30_000));
  app.dropResponseIf(request => request === '/v1/usage/batches');
  await expect(app.run(commands.sync)).rejects.toThrow('relay_transport_failed');
  const oldOutbox = app.uploads().at(-1);
  const original = await app.read('/v1/usage/weekly');
  expect(original.totals.event_count).toBe('3');
  // Upgrade the same on-disk v1 configuration before switching.
  {
    using state = openLocal(app.root.directory, 'sync');
    state.exec('ALTER TABLE progress DROP COLUMN pending_sources; PRAGMA user_version=1;');
  }
  await expect(app.run(commands.doctor)).resolves.toMatchObject({ active_epoch: 1 });
  app.dropResponseIf(request => request === '/v1/usage/rebuilds');
  await expect(app.run(switchToCc)).rejects.toThrow('relay_transport_failed');
  expect(app.requests.at(-2)).toEqual({ path: '/v1/me', body: '' });
  expect(app.requests.at(-3)).toEqual({ path: '/v1/usage/batches', body: oldOutbox });
  expect(await app.run(commands.doctor)).toMatchObject({ active_epoch: 1, remote_active_epoch: 1, remote_staging_epoch: 2 });

  expect(await app.run(commands.sync)).toMatchObject({ caught_up: false, active_epoch: 1, staging_epoch: 2, known_gap: true, batches: 0,
    sources: expect.arrayContaining([{ source: 'cc-switch', skipped_or_incomplete: true, discovered: 0, queued_changes: 0,
      totals: expect.any(Object) }]) });
  expect(await app.run(commands.doctor)).toMatchObject({ ok: false,
    sources: expect.arrayContaining([{ source: 'cc-switch', available: false }]) });
  expect(await app.read('/v1/usage/weekly')).toMatchObject({ totals: original.totals, sources: [{ active_epoch: 1, rebuilding: true }] });

  {
    using writer = ccWriter(path);
    const add = insertCc(writer);
    writer.exec('BEGIN');
    for (let i = 0; i < rowCount; i++) {
      const createdAt = now / 1000 - 60 - 2 * (rowCount - i - 1);
      add.run(`switch-${i}`, i % 2 === 0 ? 'codex' : 'kimi', 'gpt-5', 7, 3, 0, 0, 1, '0.000001', createdAt);
    }
    writer.exec('COMMIT');
  }
  app.dropResponseIf((request, body) => request === '/v1/usage/batches' && JSON.parse(body).snapshot?.page_no === 0);
  await expect(app.run(commands.sync)).rejects.toThrow('relay_transport_failed');
  expect(await app.run(commands.doctor)).toMatchObject({
    active_epoch: 1, remote_active_epoch: 1, remote_staging_epoch: 2, outbox_batches: pageCount,
  });
  expect(await app.read('/v1/usage/weekly')).toMatchObject({ totals: original.totals, sources: [{ active_epoch: 1, rebuilding: true }] });
  expect(app.db.prepare('SELECT next_page FROM source_epochs WHERE source_epoch=2').get()?.next_page).toBe(1);
  expect(await app.run(commands.sync)).toMatchObject({ active_epoch: 2, replayed_batches: pageCount, events: 0, known_gap: false });
  const pages = submitted(app).filter(row => row.source_epoch === 2 && row.snapshot);
  expect(pages.slice(1).map(row => [row.snapshot!.page_no, row.events.length, row.source_id])).toEqual(
    Array.from({ length: pageCount }, (_, i) => [i, i === pageCount - 1 ? 1 : 100, sourceId]),
  );
  expect(pages[0]).toEqual(pages[1]);
  expect(pages.slice(0, -1).every(row => !row.weekly_quota_snapshots)).toBe(true);
  const events = pages.slice(1).flatMap(row => row.events);
  expect(events.filter(row => row.adapter_version !== 'cc-switch-v1').map(row => row.service_kind)).toEqual(['claude-cage']);
  expect(new Set(events.map(row => row.event_id)).size).toBe(rowCount + 1);
  const requests = app.requests.filter(row => row.path === '/v1/usage/rebuilds');
  expect(requests).toHaveLength(3);
  expect(requests[1]!.body).toBe(requests[2]!.body);
  expect(JSON.parse(requests[1]!.body)).toMatchObject({ source_id: sourceId, expected_active_epoch: 1 });
  expect(app.requests.filter(row => row.path === '/v1/pair/redeem')).toHaveLength(1);
  expect(await app.read('/v1/usage/weekly')).toMatchObject({
    totals: { event_count: '24000', total_tokens: '240000', cost_micro_usd: '24000', known_cost_micro_usd: '24000' },
    sources: [{ source_id: sourceId, active_epoch: 2, rebuilding: false }],
    weekly_quota_snapshots: expect.arrayContaining([
      expect.objectContaining({ provider: 'codex', used_bps: 1725, window_minutes: 10080 }),
      expect.objectContaining({ provider: 'kimi', used_bps: 2750, window_minutes: 10080 }),
    ]),
  });
  expect(await app.run(switchToCc)).toMatchObject({ active_epoch: 2, events: 0 });
  expect(app.requests.filter(row => row.path === '/v1/usage/rebuilds')).toHaveLength(3);

  const checkpoint = () => {
    using state = openLocal(app.root.directory, 'read');
    return state.prepare('SELECT value FROM file_checkpoints WHERE id=?').get(ccSwitchCheckpoint)?.value;
  };
  const startingCheckpoint = checkpoint();
  expect(startingCheckpoint).toBeTypeOf('string');
  const saved = `${path}.saved`;
  renameSync(path, saved);
  expect(await app.run(commands.sync)).toMatchObject({ active_epoch: 2, known_gap: true, events: 0 });
  expect(checkpoint()).toBe(startingCheckpoint);
  write(path, 'malformed SQLite fixture');
  expect(await app.run(commands.sync)).toMatchObject({ active_epoch: 2, known_gap: true, events: 0 });
  expect(checkpoint()).toBe(startingCheckpoint);
  rmSync(path);
  renameSync(saved, path);
  expect(await app.run(commands.sync)).toMatchObject({ active_epoch: 2, known_gap: false, events: 0 });
}, 60_000);

test('state directory refuses Git paths and pre-existing unprotected directories', () => {
  const root = sandbox(); cleanups.push(root.cleanup);
  expect(() => stateDirectory({ SUBPULSE_CLI_SYNC_HOME: root.directory })).toThrow('state_directory_inside_repository');
  const unsafe = join(root.base, 'open-state');
  mkdirSync(unsafe, { mode: 0o755 });
  expect(() => secureDir(unsafe, false)).toThrow('unsafe_state_permissions');
  secureDir(root.directory, true);
  expect(() => secureDir(root.directory, false)).not.toThrow();
});
