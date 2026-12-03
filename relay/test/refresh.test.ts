import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Agent, get } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import type { ServerResponse } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { authenticate, createPair, redeem, revoke } from '../src/auth.ts';
import type { Grant } from '../src/auth.ts';
import { digest, iso } from '../src/contract.ts';
import { initialize, openDb } from '../src/db.ts';
import type { RefreshOptions } from '../src/refresh.ts';
import { createRelayServer } from '../src/server.ts';

const waitPath = '/v1/usage/refresh-wait';
const triggerPath = '/v1/usage/refresh';
const completePath = '/v1/usage/refresh-complete';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

async function fixture(options?: RefreshOptions) {
  const db = openDb(':memory:', true);
  let advance = 0;
  const clock = () => Date.now() + advance;
  const initial = initialize(db, clock());
  const admin = authenticate(db, `Bearer ${initial.admin_token}`, clock());
  function pair(scope: Grant, source?: string, issuer = admin) {
    const code = createPair(db, issuer, { scope, ...(source ? { source_id: source } : {}) }, clock()).pair_code;
    return redeem(db, { scope, pair_code: code, device_label: 'fixture', installation_id: randomUUID() }, clock());
  }
  function otherWorkspace() {
    const workspace = randomUUID(), principal = randomUUID(), token = 'b'.repeat(43);
    db.prepare('INSERT INTO workspaces VALUES (?, ?)').run(workspace, iso(clock()));
    db.prepare(`INSERT INTO principals (workspace_id,principal_id,token_hash,scope,label,created_at_utc) VALUES (?,?,?,'pair:admin','fixture',?)`)
      .run(workspace, principal, digest(token), iso(clock()));
    return authenticate(db, `Bearer ${token}`, clock());
  }
  const writer = pair('usage:write:self', 'fixture-desktop');
  const reader = pair('usage:read');
  const server = createRelayServer(db, clock, undefined, options);
  const requests: { path: string; response: ServerResponse }[] = [];
  server.on('request', (req, response) => requests.push({ path: req.url!, response }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => {
    if (server.listening) {
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    }
    db.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  function call(path: string, token?: string, body?: object, signal?: AbortSignal) {
    return fetch(base + path, { signal, method: body ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
  }
  const wait = (token = writer.token, signal?: AbortSignal) => call(waitPath, token, undefined, signal);
  const pull = (body = {}, token = reader.token, signal?: AbortSignal) => call(triggerPath, token, body, signal);
  const complete = (request_id: string, status = 'completed', token = writer.token) => call(completePath, token, { request_id, status });
  const seen = async (path: string, count = 1) => {
    await vi.waitFor(() => expect(requests.filter(item => item.path === path)[count - 1]?.response.req.complete).toBe(true), { interval: 5 });
    return requests.filter(item => item.path === path)[count - 1]!.response;
  };
  return { base, server, writer, reader, admin, pair, otherWorkspace, wait, pull, complete, call, seen,
    revokeWriter: () => revoke(db, admin, writer.principal_id, clock()), tick: (ms: number) => { advance += ms; } };
}

test('offline returns immediately and refresh requests retain origin, JSON, method, auth and workspace checks', async () => {
  const app = await fixture();
  await app.call('/health');
  const start = performance.now();
  const offline = await (await app.pull()).json();
  expect(performance.now() - start).toBeLessThan(50);
  expect(offline).toMatchObject({ status: 'offline', sources: [], server_time_utc: expect.any(String) });
  const alien = app.otherWorkspace();
  const alienWriter = app.pair('usage:write:self', 'other-workspace-source', alien);
  const alienPoll = app.wait(alienWriter.token);
  await app.seen(waitPath);
  expect(await (await app.pull()).json()).toMatchObject({ status: 'offline' });
  expect((await app.pull({ source_id: alienWriter.allowed_source_id })).status).toBe(404);
  expect((await app.pull({ source_id: 'bad id' })).status).toBe(400);
  expect((await app.pull({ command: 'anything' })).status).toBe(400);
  expect((await app.pull({}, app.writer.token)).status).toBe(403);
  expect((await app.wait(app.reader.token)).status).toBe(403);
  expect((await app.complete(randomUUID(), 'completed', app.reader.token)).status).toBe(403);
  expect((await app.call(waitPath)).status).toBe(401);
  expect((await app.call(waitPath + '?x=1', app.writer.token)).status).toBe(400);
  expect((await app.call(triggerPath, app.reader.token)).status).toBe(404);
  for (const header of ['Origin', 'Referer']) {
    expect((await fetch(app.base + waitPath, { headers: { Authorization: `Bearer ${app.writer.token}`, [header]: app.base } })).status).toBe(403);
  }
  const authorization = { Authorization: `Bearer ${app.reader.token}` };
  expect((await fetch(app.base + triggerPath, { method: 'POST', body: '{}', headers: authorization })).status).toBe(415);
  expect((await fetch(app.base + triggerPath, { method: 'POST', body: ' '.repeat(256 * 1024 + 1),
    headers: { ...authorization, 'Content-Type': 'application/json' } })).status).toBe(413);
  app.server.close();
  expect((await alienPoll).status).toBe(503);
});

test('supersedes an older poll, delivers once, coalesces pulls and enforces cooldown for 30 seconds', async () => {
  const app = await fixture();
  const older = app.wait();
  await app.seen(waitPath);
  const desktop = app.wait();
  const superseded = await older;
  expect(superseded.status).toBe(204);
  expect(superseded.headers.get('connection')).toBe('close');
  expect(superseded.headers.get('cache-control')).toBe('no-store');
  expect(superseded.headers.get('x-content-type-options')).toBe('nosniff');
  const pullA = app.pull();
  const response = await desktop;
  expect(response.status).toBe(200);
  const job = await response.json();
  expect(job).toMatchObject({ request_id: expect.any(String), expires_at_utc: expect.any(String),
    remaining_ttl_ms: expect.any(Number), server_time_utc: expect.any(String) });
  expect(job.remaining_ttl_ms).toBeGreaterThan(24_000);
  const pullB = app.pull({ source_id: app.writer.allowed_source_id });
  await app.seen(triggerPath, 2);
  expect(await (await app.wait()).json()).toMatchObject({ request_id: job.request_id });
  const other = app.pair('usage:write:self', 'other-desktop');
  expect(await (await app.complete(job.request_id, 'completed', other.token)).json()).toMatchObject({ acknowledged: false });
  expect(await (await app.complete(job.request_id)).json()).toMatchObject({ acknowledged: true, request_id: job.request_id });
  for (const pull of [pullA, pullB]) {
    expect(await (await pull).json()).toMatchObject({ status: 'completed', request_id: job.request_id,
      sources: [{ source_id: app.writer.allowed_source_id, status: 'completed', completed_at_utc: expect.any(String) }] });
  }
  expect(await (await app.complete(job.request_id, 'failed')).json()).toMatchObject({ acknowledged: true });
  const nextPoll = app.wait();
  await app.seen(waitPath, 4);
  expect(await (await app.pull()).json()).toMatchObject({ status: 'cooldown', retry_after_sec: 30 });
  app.tick(29_000);
  expect(await (await app.pull()).json()).toMatchObject({ status: 'cooldown', retry_after_sec: 1 });
  app.tick(1_001);
  const nextPull = app.pull();
  const next = await (await nextPoll).json();
  expect(next.request_id).not.toBe(job.request_id);
  await app.complete(next.request_id, 'failed');
  expect(await (await nextPull).json()).toMatchObject({ status: 'failed', request_id: next.request_id,
    sources: [{ source_id: app.writer.allowed_source_id, status: 'failed' }] });
});

test('turnaround grace queues a pending job, phone timeout keeps it live, and expired receipts are rejected', async () => {
  const app = await fixture({ waitMs: 200, phoneWaitMs: 200, graceMs: 1_000 });
  expect((await app.wait()).status).toBe(204);
  const phone = app.pull();
  await app.seen(triggerPath);
  const job = await (await app.wait()).json();
  expect(await (await phone).json()).toMatchObject({ status: 'timeout', request_id: job.request_id,
    sources: [{ source_id: app.writer.allowed_source_id, status: 'timeout' }] });
  expect((await app.call(completePath, app.writer.token, { request_id: job.request_id, status: 'failed', error_code: 'free text' })).status).toBe(400);
  expect((await app.call(completePath, app.writer.token, { request_id: 'opaque', status: 'failed' })).status).toBe(400);
  expect((await app.call(completePath, app.writer.token, { request_id: job.request_id, status: 'busy' })).status).toBe(400);
  expect((await app.call(completePath, app.writer.token, { request_id: job.request_id, status: 'failed', data: 'extra' })).status).toBe(400);
  const retry = app.pull();
  await app.seen(triggerPath, 2);
  expect(await (await app.call(completePath, app.writer.token, { request_id: job.request_id, status: 'failed', error_code: 'collector_busy' })).json())
    .toMatchObject({ acknowledged: true });
  expect(await (await retry).json()).toMatchObject({ status: 'failed', request_id: job.request_id });
  app.tick(30_001);
  const desktop = app.wait();
  await app.seen(waitPath, 3);
  const phone2 = app.pull();
  const later = await (await desktop).json();
  app.tick(25_001);
  expect(await (await app.complete(later.request_id)).json()).toMatchObject({ acknowledged: false });
  expect(await (await phone2).json()).toMatchObject({ status: 'timeout' });
  expect(await (await app.pull()).json()).toMatchObject({ status: 'offline' });
});

test('aborted desktop polls and revoked credentials stop appearing online', async () => {
  const app = await fixture({ waitMs: 500 });
  expect((await app.wait()).status).toBe(204);
  const abort = new AbortController();
  const desktop = app.wait(app.writer.token, abort.signal).catch(() => null);
  const response = await app.seen(waitPath, 2);
  const closed = once(response, 'close');
  abort.abort();
  await closed;
  expect(await desktop).toBeNull();
  expect(await (await app.pull()).json()).toMatchObject({ status: 'offline' });
  const revokedPoll = app.wait();
  await app.seen(waitPath, 3);
  app.revokeWriter();
  expect(await (await app.pull()).json()).toMatchObject({ status: 'offline' });
  expect((await app.wait()).status).toBe(401);
  app.server.close();
  expect((await revokedPoll).status).toBe(503);
});

test('restores the normal request timeout before ending an idle poll and reuses its keep-alive socket', async () => {
  const app = await fixture({ waitMs: 30 });
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  let pollSocket: ServerResponse['socket'] = null;
  let atPollResponse: number | undefined;
  let reusedSocket: ServerResponse['socket'] = null;
  let atNextRequest: number | undefined;
  app.server.prependListener('request', (req, res) => {
    if (req.url === waitPath) {
      pollSocket = req.socket;
      const writeHead = res.writeHead.bind(res);
      res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
        atPollResponse = req.socket.timeout;
        return writeHead(...args);
      }) as typeof res.writeHead;
    } else if (req.url === '/health') {
      reusedSocket = req.socket;
      atNextRequest = req.socket.timeout;
    }
  });
  function status(path: string) {
    return new Promise<number | undefined>((resolve, reject) => {
      get(app.base + path, { agent, headers: { Authorization: `Bearer ${app.writer.token}` } }, res => {
        res.resume();
        res.once('end', () => resolve(res.statusCode));
        res.once('error', reject);
      }).once('error', reject);
    });
  }
  try {
    expect(await status(waitPath)).toBe(204);
    expect(atPollResponse).toBe(15_000);
    expect(await status('/health')).toBe(200);
    expect(pollSocket).not.toBeNull();
    expect(reusedSocket).toBe(pollSocket);
    expect(atNextRequest).toBe(15_000);
  } finally {
    agent.destroy();
  }
});

test('both parked pools free regular request capacity and enforce their own limits', async () => {
  const app = await fixture({ desktopLimit: 18, phoneLimit: 18, workspacePhoneLimit: 17 });
  const polls = Array.from({ length: 18 }, (_, index) =>
    app.wait(app.pair('usage:write:self', `source-${index}`).token));
  await app.seen(waitPath, 18);
  expect((await app.wait()).status).toBe(503);
  expect((await app.call('/health')).status).toBe(200);
  const pulls = Array.from({ length: 17 }, () => app.pull());
  const jobs = await Promise.all(polls.map(async response => (await response).json()));
  expect(new Set(jobs.map(job => job.request_id)).size).toBe(1);
  await app.seen(triggerPath, 17);
  expect((await app.pull()).status).toBe(503);
  expect((await app.call('/v1/usage/weekly', app.reader.token)).status).toBe(200);
  const alien = app.otherWorkspace();
  const alienWriter = app.pair('usage:write:self', 'alien', alien);
  const alienReader = app.pair('usage:read', undefined, alien);
  const alienPoll = app.wait(alienWriter.token);
  await app.seen(waitPath, 20);
  const abort = new AbortController();
  const alienPhone = app.pull({}, alienReader.token, abort.signal).catch(() => null);
  await alienPoll;
  const response = await app.seen(triggerPath, 19);
  // The global cap applies even when the caller's workspace has spare capacity.
  expect((await app.pull({}, alienReader.token)).status).toBe(503);
  const closed = once(response, 'close');
  abort.abort();
  await closed;
  expect(await alienPhone).toBeNull();
  const replacement = app.pull({}, alienReader.token);
  await app.seen(triggerPath, 21);
  const start = performance.now();
  const stopped = new Promise<void>((resolve, reject) => app.server.close(error => error ? reject(error) : resolve()));
  for (const pending of [...pulls, replacement]) expect((await pending).status).toBe(503);
  expect(performance.now() - start).toBeLessThan(1_000);
  await stopped;
});

test('the default poll survives 15s, the phone times out at 6s, and server.close aborts a fresh poll', async () => {
  const app = await fixture();
  const poll = app.wait();
  const response = await app.seen(waitPath);
  expect(response.socket?.timeout).toBe(35_000);
  await delay(15_100);
  expect(response.destroyed).toBe(false);
  const started = performance.now();
  const phone = app.pull();
  const job = await (await poll).json();
  expect(await (await phone).json()).toMatchObject({ status: 'timeout', request_id: job.request_id });
  expect(performance.now() - started).toBeGreaterThanOrEqual(5_990);
  const other = app.pair('usage:write:self', 'second-desktop');
  const idle = app.wait(other.token);
  await app.seen(waitPath, 2);
  await new Promise<void>((resolve, reject) => app.server.close(error => error ? reject(error) : resolve()));
  expect((await idle).status).toBe(503);
}, 28_000);
