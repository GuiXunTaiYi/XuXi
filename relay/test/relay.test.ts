import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { authenticate, createPair, redeem } from '../src/auth.ts';
import { runRelay } from '../src/cli.ts';
import { digest, payloadHash } from '../src/contract.ts';
import type { Upsert, UsageEvent } from '../src/contract.ts';
import { initialize, openDb, version } from '../src/db.ts';
import { ingest, rebuild } from '../src/ledger.ts';
import { claim, preview, usage, weekly } from '../src/query.ts';
import { createRelayServer } from '../src/server.ts';

const now = Date.parse('2026-11-26T14:00:00Z');
const span = { from: '2026-11-25T00:00:00.000000000Z', to: '2026-11-26T14:00:00.000000000Z' };
const historical = { coverage_start_utc: '2026-11-25T00:00:00Z', coverage_end_utc: '2026-11-26T14:00:00Z', known_gap: false, caught_up: true };
const issue = (kind: 'usage:write:self' | 'usage:read') => ({ scope: kind, installation_id: randomUUID(), device_label: 'fixture' });
function fixture() {
  const db = openDb(':memory:', true);
  const first = initialize(db, now);
  const admin = authenticate(db, `Bearer ${first.admin_token}`, now);
  const write = redeem(db, { ...issue('usage:write:self'), pair_code: createPair(db, admin, { scope: 'usage:write:self', source_id: 'authority' }, now).pair_code }, now);
  const read = redeem(db, { ...issue('usage:read'), pair_code: createPair(db, admin, { scope: 'usage:read' }, now).pair_code }, now);
  const source = write.allowed_source_id!;
  const writer = authenticate(db, `Bearer ${write.token}`, now);
  const reader = authenticate(db, `Bearer ${read.token}`, now);
  const begin = (active: number | null) => rebuild(db, writer, { source_id: source, expected_active_epoch: active, rebuild_id: randomUUID(), replace_staging: false }, now).source_epoch;
  const upload = (value: unknown) => ingest(db, writer, value, now);
  const report = () => usage(db, reader, span, now);
  return { db, writer, admin, begin, upload, source, reader, report, writeToken: write.token, readToken: read.token };
}
function event(id: string, seq: string, hour = '10', amount = '8'): Upsert {
  return { event_id: id, source_seq: seq, op: 'upsert', occurred_at_utc: `2026-11-26T${hour}:23:00Z`, provider: 'openai', account_ref: 'acct_a',
    service_kind: 'subscription', asked_model: 'gpt-5', served_model: 'gpt-5-mini', served_tier: null, adapter_version: 'fixture-v1',
    meter_schema: 'split-v1', input_uncached: amount, cache_read: '1', cache_write_5m: '0', cache_write_1h: '0', output_tokens: '2',
    reasoning_tokens: '1', request_count: '1', attempt_count: '1', cost_micro_usd: null, pricing_status: 'unpriced', pricing_version: null, priced_at_utc: null };
}
function batch(source_epoch: number, coverage_seq: string, events: UsageEvent[], snapshot?: { page_no: number; final: boolean }, batch_id = randomUUID() as string) {
  const payload = { source_id: 'authority', source_epoch, batch_id, source_as_of_utc: '2026-11-26T14:00:00Z', events,
    coverage: { ...historical, caught_up: snapshot?.final ?? true, coverage_seq }, ...(snapshot ? { snapshot } : {}) };
  return { ...payload, payload_hash: payloadHash(payload) };
}
function reseal(original: ReturnType<typeof batch>, fields: object) {
  const { payload_hash, ...base } = original;
  const payload = { ...base, ...fields };
  return { ...payload, payload_hash: payloadHash(payload) };
}
const remove = (id: string, seq: string): UsageEvent => ({ event_id: id, source_seq: seq, op: 'delete' });

describe('relay ledger', () => {
  test('corrects late counts and cross-hour changes, retracts deletions and replays the original receipt', () => {
    const { db, begin, upload, report } = fixture();
    using database = db;
    const epoch = begin(null);
    const initial = batch(epoch, '1', [event('a', '1')], { page_no: 0, final: true });
    const ack = upload(initial);
    expect(upload(initial)).toEqual(ack);
    upload(batch(epoch, '2', [event('a', '2', '10', '12')]));
    expect(report().totals.input_uncached).toBe('12');
    upload(batch(epoch, '3', [event('a', '3', '11', '15')]));
    expect(db.prepare('SELECT bucket_hour_utc FROM usage_buckets_derived').all()).toEqual([{ bucket_hour_utc: '2026-11-26T11:00:00.000000000Z' }]);
    expect(report().totals).toMatchObject({ input_uncached: '15', event_count: '1', known_cost_micro_usd: null });
    upload(batch(epoch, '4', [remove('a', '4')]));
    upload(batch(epoch, '5', [event('a', '2', '10', '12')]));
    expect(db.prepare('SELECT op FROM usage_events').get()?.op).toBe('delete');
    expect(db.prepare('SELECT count(*) AS n FROM usage_buckets_derived').get()?.n).toBe(0);
    expect(report().sources[0]?.coverage_status).toBe('observed_zero');
    expect(() => upload(batch(epoch, '4', [], undefined, initial.batch_id))).toThrow('batch_hash_conflict');
  });
  test('converges across shuffled valid batches; quantities are exact above JS and SQLite integer limits', () => {
    function outcome(reverse: boolean) {
      const { db, begin, upload, report } = fixture();
      using database = db;
      const epoch = begin(null);
      upload(batch(epoch, '1', [], { page_no: 0, final: true }));
      const huge = '922337203685477580799';
      const changes = [batch(epoch, '2', [event('a', '5'), event('b', '6')]),
        batch(epoch, '3', [event('a', '7', '11', huge)]), batch(epoch, '4', [remove('b', '9')]),
        batch(epoch, '5', [event('c', '12', '11', huge)])];
      for (const change of reverse ? changes.reverse() : changes) { const receipt = upload(change); expect(upload(change)).toEqual(receipt); }
      return { totals: report().totals, buckets: db.prepare('SELECT * FROM usage_buckets_derived').all() };
    }
    const left = outcome(false), right = outcome(true);
    expect(left).toEqual(right);
    expect(left.totals.input_uncached).toBe('1844674407370955161598');
  });
  test('same sequence with divergent content rolls back the whole batch, even after a newer revision', () => {
    const { db, begin, upload, report } = fixture();
    using database = db;
    const epoch = begin(null);
    upload(batch(epoch, '1', [event('a', '1')], { page_no: 0, final: true }));
    upload(batch(epoch, '2', [event('a', '2')]));
    expect(() => upload(batch(epoch, '3', [event('new', '4'), event('a', '1', '10', '99')]))).toThrow('event_version_conflict');
    expect(db.prepare('SELECT count(*) AS n FROM ingest_batches').get()?.n).toBe(2);
    expect(db.prepare('SELECT count(*) AS n FROM event_versions').get()?.n).toBe(2);
    expect(report().totals.input_uncached).toBe('8');
  });
  test('serves old generation and watermarks until contiguous snapshot pages atomically switch', () => {
    const { db, begin, upload, report } = fixture();
    using database = db;
    const first = begin(null);
    const old = batch(first, '1', [event('a', '21')], { page_no: 0, final: true });
    upload(old);
    const second = begin(first);
    expect(() => upload(batch(second, '2', [], { page_no: 1, final: true }))).toThrow('snapshot_page_out_of_order');
    upload(batch(second, '1', [event('b', '1', '10', '19')], { page_no: 0, final: false }));
    expect(report()).toMatchObject({ totals: { input_uncached: '8' }, sources: [{ active_epoch: first, rebuilding: true, coverage_end_utc: span.to }] });
    const final = batch(second, '2', [event('a', '2', '11', '5')], { page_no: 1, final: true });
    expect(upload(final)).toMatchObject({ activated: true });
    expect(upload(final)).toMatchObject({ activated: true });
    expect(report()).toMatchObject({ totals: { input_uncached: '24' }, sources: [{ active_epoch: second, rebuilding: false }] });
    expect(() => upload(old)).toThrow('stale_epoch');
  });
  test('quarantines future events, keeps nanosecond time and lets a higher version restore contribution', () => {
    const { db, begin, upload, report } = fixture();
    using database = db;
    const epoch = begin(null);
    const occurred_at_utc = '2026-11-26T19:45:00.000000123+05:30';
    upload(batch(epoch, '1', [{ ...event('a', '1'), occurred_at_utc }], { page_no: 0, final: true }));
    expect(db.prepare('SELECT occurred_at_utc,clock_status FROM usage_events').get()).toEqual({ occurred_at_utc: '2026-11-26T14:15:00.000000123Z', clock_status: 'suspect_clock' });
    expect(report()).toMatchObject({ totals: { event_count: '0' }, sources: [{ suspect_clock_count: '1', coverage_flags: ['known_gap'] }] });
    upload(batch(epoch, '2', [event('a', '2')]));
    expect(report()).toMatchObject({ totals: { event_count: '1' }, sources: [{ suspect_clock_count: '0' }] });
  });
  test('queries exact half-open non-hour/DST/leap-date instants and flags ambiguous allocations', () => {
    const { db, begin, upload, admin, reader, report } = fixture();
    using database = db;
    const epoch = begin(null);
    upload(batch(epoch, '1', [
      { ...event('leap', '1'), occurred_at_utc: '2024-02-29T23:59:59.999999999+05:30' },
      { ...event('after', '2'), occurred_at_utc: '2024-03-01T00:00:00+05:30' },
      { ...event('dst-one', '3'), occurred_at_utc: '2026-11-01T01:30:00-04:00' },
      { ...event('dst-two', '4'), occurred_at_utc: '2026-11-01T01:30:00-05:00' }, event('a', '5')], { page_no: 0, final: true }));
    expect(usage(db, reader, { from: '2024-02-29T17:30:00.000000000Z', to: '2024-02-29T18:30:00.000000000Z' }, now).totals.event_count).toBe('1');
    expect(usage(db, reader, { from: '2026-11-01T05:30:00.000000000Z', to: '2026-11-01T06:30:00.000000000Z' }, now).totals.event_count).toBe('1');
    const binding = { account_ref: 'acct_a', service_kind: 'subscription', subscription_id: 'plan_a', effective_from_utc: '2026-11-25T00:00:00Z', effective_to_utc: null };
    expect(preview(db, reader, binding, now).changes).toMatchObject([{ transition: 'unassigned->plan_a', totals: { event_count: '1' } }]);
    const claimed = claim(db, admin, binding);
    expect(claim(db, admin, binding)).toEqual(claimed);
    expect(report().allocated).toMatchObject([{ subscription_id: 'plan_a' }]);
    claim(db, admin, { ...binding, subscription_id: 'plan_b' });
    expect(report().unassigned).toMatchObject([{ status: 'ambiguous' }]);
    expect(report().allocated).toEqual([]);
  });
});

test('CC Switch reported costs and all service groups survive atomic replacement and appear in summaries', () => {
  const { db, begin, upload, report, reader } = fixture();
  using database = db;
  const first = begin(null);
  upload(batch(first, '1', [event('old', '1', '10', '50000')], { page_no: 0, final: true }));
  const second = begin(first);
  const groups = [
    ['agy', 'google'], ['codex', 'openai'], ['dsh', 'dsh'],
    ['kimi-code', 'moonshot'], ['opencode', 'opencode'], ['zcode', 'zcode'],
  ] as const;
  const rows: Upsert[] = groups.map(([service_kind, provider]) => {
    const row = event(digest(service_kind), '1');
    return { ...row, service_kind, provider, account_ref: null, asked_model: null, reasoning_tokens: '0',
      adapter_version: 'cc-switch-v1', cost_micro_usd: '9007199254740993', pricing_status: 'upstream_reported',
      pricing_version: 'cc-switch-v1', priced_at_utc: row.occurred_at_utc };
  });
  const page = batch(second, '1', rows, { page_no: 0, final: false });
  for (const fields of [{ pricing_version: null }, { pricing_status: 'priced' }, { provider: 'openai' },
    { cost_micro_usd: null }, { priced_at_utc: '2026-11-26T11:00:00Z' }, { cache_write_1h: '1' }]) {
    expect(() => upload(reseal(page, { events: [{ ...rows[0], ...fields }] }))).toThrow('invalid_request');
  }
  upload(page);
  expect(report()).toMatchObject({ totals: { event_count: '1', input_uncached: '50000', known_cost_micro_usd: null },
    sources: [{ active_epoch: first, rebuilding: true }] });
  const cage = { ...event('cage', '1'), provider: 'anthropic', service_kind: 'claude-cage' };
  upload(batch(second, '1', [cage], { page_no: 1, final: true }));
  const allReported = String(6n * 9007199254740993n);
  expect(report()).toMatchObject({
    totals: { event_count: '7', input_uncached: '56', known_cost_micro_usd: allReported, known_cost_count: '6', unpriced_count: '1' },
    sources: [{ active_epoch: second, rebuilding: false }],
  });
  const view = weekly(db, reader, new URLSearchParams(), now);
  expect(view.totals).toMatchObject({ known_cost_micro_usd: allReported, cost_micro_usd: null, unpriced_count: '1' });
  expect(view.by_provider_model).toHaveLength(7);
  const breakdown = new Map(view.by_provider_model.map(group => [group.provider, group.totals]));
  for (const row of rows) expect(breakdown.get(row.service_kind)).toMatchObject({
    event_count: '1', cost_micro_usd: row.cost_micro_usd, known_cost_micro_usd: row.cost_micro_usd, unpriced_count: '0',
  });
  expect(breakdown.get('claude-cage')).toMatchObject({ event_count: '1', unpriced_count: '1', cost_micro_usd: null });
});

test('weekly HTTP view authorizes readers, validates dates and quotas, and replaces the account pool across devices', async () => {
  const app = fixture();
  using db = app.db;
  const pair = createPair(db, app.admin, { scope: 'usage:write:self', source_id: 'second' }, now);
  const second = redeem(db, { ...issue('usage:write:self'), pair_code: pair.pair_code }, now);
  const secondWriter = authenticate(db, `Bearer ${second.token}`, now);
  const secondEpoch = rebuild(db, secondWriter, {
    source_id: 'second', expected_active_epoch: null, rebuild_id: 'second-first', replace_staging: false
  }, now).source_epoch;
  const quota = { provider: 'codex', account_ref: 'acct_a', pool_id: 'codex', window_minutes: 10080,
    used_bps: 3500, resets_at_utc: '2026-11-27T15:00:00Z', source_as_of_utc: '2026-11-26T12:00:00Z' };
  const priced: Upsert = { ...event('codex-priced', '1'), service_kind: 'codex', cost_micro_usd: '0',
    pricing_status: 'priced', pricing_version: 'fixture', priced_at_utc: quota.source_as_of_utc };
  const current = reseal(batch(app.begin(null), '1', [
    priced, { ...priced, event_id: 'claude', service_kind: 'claude-cage', meter_schema: 'legacy-v1' },
    { ...event('codex-unpriced', '1'), service_kind: 'codex' },
    { ...event('exclude', '1'), service_kind: 'codex', occurred_at_utc: '2026-11-19T13:59:59.999999999Z' },
    { ...event('include', '1'), provider: 'moonshot', service_kind: 'kimi-code', served_model: 'kimi-k2.5',
      occurred_at_utc: '2026-11-19T14:00:00Z' },
    { ...event('after', '1'), service_kind: 'codex', occurred_at_utc: '2026-11-26T14:00:00Z' },
    { ...event('boundary-fraction', '1'), service_kind: 'codex', occurred_at_utc: '2026-11-19T14:00:00.000000001Z' },
  ], { page_no: 0, final: true }), { weekly_quota_snapshots: [quota] });
  let clock = now;
  const server = createRelayServer(db, () => clock);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (query = '', token = app.readToken) => fetch(`${url}/v1/usage/weekly${query}`,
    { headers: { Authorization: `Bearer ${token}` } });
  const post = (body: object, token = app.writeToken) => fetch(`${url}/v1/usage/batches`, { method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    expect((await get('', app.writeToken)).status).toBe(403);
    expect((await post(current, app.readToken)).status).toBe(403);
    expect((await post(current, second.token)).status).toBe(403);
    const badBatch = reseal(current, { weekly_quota_snapshots: [{ ...quota, window_minutes: 300 }] });
    expect((await post(badBatch)).status).toBe(400);
    expect((await post(reseal(current, { weekly_quota_snapshots: [{ ...quota, used_bps: 0.25 }] }))).status).toBe(400);
    expect((await post(reseal(current, { weekly_quota_snapshots: [{ ...quota, source_as_of_utc: '2026-11-26T14:10:00Z' }] }))).status).toBe(400);
    expect(db.prepare('SELECT count(*) AS n FROM usage_events').get()?.n).toBe(0);
    const committed = await post(current);
    expect(committed.status).toBe(200);
    const receipt: unknown = await committed.json();
    expect(await (await post(current)).json()).toEqual(receipt);
    expect((await post(reseal(current, { weekly_quota_snapshots: [{ ...quota, used_bps: 1 }] }))).status).toBe(409);
    const secondUpload = (seq: string, snapshot: object, final = false) => post(reseal(
      batch(secondEpoch, seq, [], final ? { page_no: 0, final: true } : undefined),
      { source_id: 'second', weekly_quota_snapshots: [snapshot] }), second.token);
    expect((await secondUpload('1', { ...quota, used_bps: 6300, source_as_of_utc: '2026-11-26T13:00:00Z' }, true)).status).toBe(200);
    expect((await secondUpload('2', { ...quota, used_bps: 6400, source_as_of_utc: '2026-11-26T13:00:00Z' })).status).toBe(200);
    expect((await secondUpload('3', { ...quota, used_bps: 9900 })).status).toBe(200);
    expect((await post(current)).status).toBe(200);
    const weekly = await get('?days=7');
    expect(weekly.status).toBe(200);
    const legacy = await weekly.json();
    expect(await (await get()).json()).toEqual(legacy);
    expect(legacy).not.toHaveProperty('daily');
    expect(legacy).toMatchObject({
      from: '2026-11-19T14:00:00.000000000Z', to: span.to, days: 7,
      by_provider_model: [
        { provider: 'claude-cage', model: 'gpt-5-mini', totals: { event_count: '1', total_tokens: '11', cost_micro_usd: '0' } },
        { provider: 'codex', model: 'gpt-5-mini', totals: { event_count: '3', total_tokens: '36',
          cost_micro_usd: null, known_cost_micro_usd: '0', unpriced_count: '2' } },
        { provider: 'kimi-code', model: 'kimi-k2.5', totals: { event_count: '1', cost_micro_usd: null } },
      ],
      sources: expect.arrayContaining([expect.objectContaining({ source_id: app.source,
        coverage_flags: ['partial_coverage', 'unassigned_usage', 'unpriced_usage'], totals: expect.objectContaining({ event_count: '5' }) })]),
      weekly_quota_snapshots: [{ provider: 'codex', last_source_id: 'second', used_bps: 6400, stale: false,
        source_as_of_utc: '2026-11-26T13:00:00.000000000Z', resets_at_utc: '2026-11-27T15:00:00.000000000Z' }]
    });
    for (const invalid of ['days=5', 'days=0', 'days=07', 'days=7.0', 'days=', 'days=7&days=7',
      'tz_offset_minutes=841', 'tz_offset_minutes=-721', 'tz_offset_minutes=480.5', 'tz_offset_minutes=NaN',
      'tz_offset_minutes=', 'tz_offset_minutes=480&tz_offset_minutes=0', 'offset=480',
      'tz=America%2FUnknown', 'tz=', 'tz=%2B05%3A30', 'tz=UTC&tz=UTC', `tz=${'a'.repeat(101)}`,
      'tz=America%2FUnknown&tz_offset_minutes=0', 'tz=UTC&tz_offset_minutes=841']) {
      expect((await get('?' + invalid)).status, invalid).toBe(400);
    }
    const calendar = await get('?days=7&tz_offset_minutes=480');
    expect(calendar.status).toBe(200);
    expect(await calendar.json()).toMatchObject({
      days: 7, from: '2026-11-19T16:00:00.000000000Z', daily: expect.any(Array)
    });
    expect((await get('?as_of=2026-02-30T00:00:00Z')).status).toBe(400);
    expect(await (await get('?as_of=2026-11-26T14:00:00.000000001Z')).json()).toMatchObject({
      from: '2026-11-19T14:00:00.000000001Z', totals: { event_count: '5' }
    });
    clock = Date.parse(quota.resets_at_utc);
    expect(await (await get()).json()).toMatchObject({ weekly_quota_snapshots: [{ used_bps: 6400, stale: true }] });
    expect(db.prepare('SELECT count(*) AS n FROM weekly_quota_snapshots').get()?.n).toBe(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => { server.close(() => resolve()); });
  }
});

test('natural-day windows read historical active events once and bucket them by the requested local date', () => {
  const { db, begin, upload, reader } = fixture();
  using database = db;
  const at = (occurred_at_utc: string, cost: string | null = null): Upsert => ({
    ...event(occurred_at_utc, '1'), event_id: digest(occurred_at_utc), occurred_at_utc,
    cost_micro_usd: cost, pricing_status: cost === null ? 'unpriced' : 'priced',
    pricing_version: cost === null ? null : 'fixture', priced_at_utc: cost === null ? null : occurred_at_utc
  });
  upload(batch(begin(null), '1', [
    at('2026-10-27T15:59:59.999999999Z'), // outside 30 days
    at('2026-10-27T16:00:00Z'),
    at('2026-11-19T15:59:59.999999999Z'), // included in legacy 7 x 24h
    at('2026-11-19T16:00:00Z'),
    at('2026-11-25T15:59:59.999999999Z'), // local Nov 25
    at('2026-11-25T16:00:00Z', '260757966'), // local Nov 26
    at('2026-11-26T13:59:59.999999999Z'),
    at('2026-11-26T14:00:00Z'), // excluded upper bound
  ], { page_no: 0, final: true }));

  const legacy = weekly(db, reader, new URLSearchParams('days=7'), now);
  expect(legacy).toMatchObject({ from: '2026-11-19T14:00:00.000000000Z', totals: { event_count: '5' } });
  for (const [days, from, first, events] of [
    [1, '2026-11-25T16:00:00.000000000Z', '2026-11-26', 2],
    [7, '2026-11-19T16:00:00.000000000Z', '2026-11-20', 4],
    [30, '2026-10-27T16:00:00.000000000Z', '2026-10-28', 6],
  ] as const) {
    const view = weekly(db, reader, new URLSearchParams(`days=${days}&tz_offset_minutes=480`), now);
    expect(view).toMatchObject({ days, from, to: span.to, totals: { event_count: String(events), total_tokens: String(events * 12) } });
    const daily = view.daily!;
    expect(daily.map(({ date }) => date)).toEqual(Array.from({ length: days }, (_, i) =>
      new Date(Date.parse(first) + i * 86_400_000).toISOString().slice(0, 10)));
    expect(daily.at(-1)).toMatchObject({
      date: '2026-11-26', totals: { event_count: '2', total_tokens: '24', unpriced_count: '1', known_cost_count: '1',
        known_cost_micro_usd: '260757966', cost_micro_usd: null }
    });
    expect(daily.reduce((tokens, { totals }) => tokens + BigInt(totals.total_tokens), 0n)).toBe(BigInt(view.totals.total_tokens));
    if (days > 1) {
      expect(daily[0]?.totals).toMatchObject({ event_count: '1', total_tokens: '12' });
      expect(daily.at(-2)).toMatchObject({ date: '2026-11-25', totals: { event_count: '1', known_cost_micro_usd: null, unpriced_count: '1' } });
      expect(daily.at(-3)).toMatchObject({ date: '2026-11-24', totals: { event_count: '0', total_tokens: '0', unpriced_count: '0' } });
    }
  }
});

test('natural today supports an exact local midnight, default UTC and signed offset limits', () => {
  const { db, reader } = fixture();
  using database = db;
  const midnight = new URLSearchParams('days=1&tz_offset_minutes=480&as_of=2026-11-26T00:00:00%2B08:00');
  const view = weekly(db, reader, midnight, now);
  expect(view.from).toBe(view.to);
  expect(view.daily).toEqual([{ date: '2026-11-26', totals: view.totals }]);
  expect(view.totals).toMatchObject({ event_count: '0', total_tokens: '0' });
  for (const offset of ['', '&tz_offset_minutes=-720', '&tz_offset_minutes=840']) {
    const today = weekly(db, reader, new URLSearchParams('days=1' + offset), now);
    expect(today.daily?.[0]?.date).toBe(offset.endsWith('840') ? '2026-11-27' : '2026-11-26');
  }
  const month = weekly(db, reader, new URLSearchParams('days=30'), now);
  expect(month.from).toBe('2026-10-28T00:00:00.000000000Z');
  expect(month.daily).toHaveLength(30);
});

test.each([
  { transition: 'spring forward', first: '2026-03-03T05:00:00Z', previous: '2026-03-07',
    date: '2026-03-08', start: '2026-03-08T05:00:00Z', next: '2026-03-09T04:00:00Z', hours: 23 },
  { transition: 'fall back', first: '2026-10-27T04:00:00Z', previous: '2026-10-31',
    date: '2026-11-01', start: '2026-11-01T04:00:00Z', next: '2026-11-02T05:00:00Z', hours: 25 },
])('IANA weekly windows use actual local midnights at $transition', ({ first, previous, date, start, next, hours }) => {
  const { db, begin, upload, reader } = fixture();
  using database = db;
  const before = (at: string) => new Date(Date.parse(at) - 1).toISOString().replace('.999Z', '.999999999Z');
  const repeatedHour = hours === 25 ? ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z'] : [];
  upload(batch(begin(null), '1', [before(first), first, before(start), start, ...repeatedHour, before(next), next]
    .map(at => ({ ...event(digest(at), '1'), occurred_at_utc: at })), { page_no: 0, final: true }));

  const get = (days: string, asOf: string, offset?: string) => {
    const params = new URLSearchParams({ days, tz: 'America/New_York', as_of: asOf });
    if (offset !== undefined) params.set('tz_offset_minutes', offset);
    return weekly(db, reader, params, now);
  };
  const week = get('7', next);
  const count = String(2 + repeatedHour.length);
  expect(week.from).toBe(first.replace('Z', '.000000000Z'));
  expect(week.to).toBe(next.replace('Z', '.000000000Z'));
  expect(week.daily?.map(row => [row.date, row.totals.event_count]).slice(-3)).toEqual([
    [previous, '1'], [date, count], [next.slice(0, 10), '0'],
  ]);
  expect(week.daily?.[0]?.totals.event_count).toBe('1');
  expect(week.totals.event_count).toBe(String(4 + repeatedHour.length));
  expect(get('7', next, '480')).toEqual(week);

  const lastInstant = get('1', before(next));
  expect(lastInstant.from).toBe(start.replace('Z', '.000000000Z'));
  expect(lastInstant.daily?.[0]).toMatchObject({ date, totals: { event_count: String(1 + repeatedHour.length) } });
  const midnight = get('1', next);
  expect(midnight.from).toBe(midnight.to);
  expect((Date.parse(midnight.from) - Date.parse(lastInstant.from)) / 3_600_000).toBe(hours);
});

test.each([
  { transition: 'skipped midnight', tz: 'America/Havana', date: '2026-03-08',
    from: '2026-03-08T05:00:00Z', to: '2026-03-08T06:00:00Z',
    events: ['2026-03-08T04:59:59.999999999Z', '2026-03-08T05:00:00Z', '2026-03-08T05:30:00Z'] },
  { transition: 'repeated midnight', tz: 'America/St_Johns', date: '2009-11-01',
    from: '2009-11-01T02:30:00Z', to: '2009-11-01T03:31:00Z',
    events: ['2009-11-01T02:30:00Z', '2009-11-01T02:31:00Z', '2009-11-01T03:30:00Z'] },
])('IANA daily windows bucket events by their true date at a $transition', ({ tz, date, from, to, events }) => {
  const { db, begin, upload, reader } = fixture();
  using database = db;
  upload(batch(begin(null), '1', events.map(at => ({ ...event(digest(at), '1'), occurred_at_utc: at })),
    { page_no: 0, final: true }));
  const view = weekly(db, reader, new URLSearchParams({ days: '1', tz, as_of: to }), now);
  expect(view.from).toBe(from.replace('Z', '.000000000Z'));
  expect(view.totals.event_count).toBe('2');
  expect(view.daily).toEqual([{ date, totals: view.totals }]);
});

test('schema v1 upgrades in place with existing events, buckets and idempotent receipts', () => {
  const app = fixture();
  using db = app.db;
  // The added table is the entire v2 migration. Restore the v1 layout before seeding its ledger.
  db.exec('DROP TABLE weekly_quota_snapshots; PRAGMA user_version=1;');
  const upload = batch(app.begin(null), '1', [event('legacy', '1')], { page_no: 0, final: true });
  const receipt = app.upload(upload);
  expect(version(db)).toBe(1);
  expect(initialize(db, now)).toEqual({ initialized: false, workspace_id: 'default', schema_version: 2 });
  expect(version(db)).toBe(2);
  expect(app.upload(upload)).toEqual(receipt);
  expect(app.report().totals).toMatchObject({ event_count: '1', input_uncached: '8' });
  expect(db.prepare('SELECT count(*) AS n FROM usage_buckets_derived').get()?.n).toBe(1);
  expect(authenticate(db, `Bearer ${app.readToken}`, now)).toEqual(app.reader);
  expect(db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk').all('weekly_quota_snapshots')
    .map(row => row.name)).toEqual(['workspace_id', 'provider', 'account_ref', 'pool_id']);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(initialize(db, now).initialized).toBe(false);
});

test('first init emits an admin once; rerun preserves principals and databases without exposing hashes', () => {
  const root = fileURLToPath(new URL('../.test-state/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const env = { RELAY_DB: join(mkdtempSync(join(root, 'cli-')), 'relay.sqlite') };
  const first = runRelay(['init'], env, now) as { admin_token: string };
  expect(first.admin_token).toHaveLength(43);
  const adminEnv = { ...env, RELAY_ADMIN_TOKEN: first.admin_token };
  const pair = runRelay(['pair', 'create', '--scope', 'usage:read'], adminEnv, now) as { pair_code: string };
  {
    using db = openDb(env.RELAY_DB);
    expect(db.prepare('SELECT token_hash FROM principals').get()?.token_hash).toBe(digest(first.admin_token));
    redeem(db, { ...issue('usage:read'), pair_code: pair.pair_code }, now);
  }
  expect(runRelay(['init'], env, now)).toEqual({ initialized: false, workspace_id: 'default', schema_version: 2 });
  const list = runRelay(['principal', 'list'], adminEnv, now) as { principals: unknown[] };
  expect(list.principals).toHaveLength(2);
  expect(JSON.stringify(list)).not.toContain('token_hash');
});
