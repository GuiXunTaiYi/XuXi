import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { authenticate, createPair, redeem } from '../../relay/src/auth.ts';
import { initialize, openDb } from '../../relay/src/db.ts';
import { createRelayServer } from '../../relay/src/server.ts';
import { runCli } from '../src/cli.ts';
import { assertSafeLoopbackUrl, extractMagpieWeeklyQuotas, readLocalGatewayQuotas } from '../src/gateways.ts';
import { assertSafeBatch, seal } from '../src/protocol.ts';
import { later, sandbox, timestamp, write } from './fixtures.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startMockMagpie(handler: (url: string, auth: string | undefined) => { status?: number; body: unknown }) {
  const server = createServer((req, res) => {
    const outcome = handler(req.url ?? '/', req.headers.authorization);
    res.statusCode = outcome.status ?? 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(outcome.body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => new Promise<void>((resolve, reject) => {
    server.close(err => (err ? reject(err) : resolve()));
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('Magpie local gateway 7-day quota adapter', () => {
  test('enforces loopback-only URLs and rejects remote hosts or embedded credentials', () => {
    expect(() => assertSafeLoopbackUrl('http://127.0.0.1:3425/v1/magpie/quotas')).not.toThrow();
    expect(() => assertSafeLoopbackUrl('http://localhost:3425')).not.toThrow();
    expect(() => assertSafeLoopbackUrl('https://127.0.0.1:3425')).toThrow('unsafe_gateway_url');
    expect(() => assertSafeLoopbackUrl('https://relay.example.com/api')).toThrow('unsafe_gateway_url');
    expect(() => assertSafeLoopbackUrl('http://192.168.1.10:3425/v1/magpie/quotas')).toThrow('unsafe_gateway_url');
    expect(() => assertSafeLoopbackUrl('http://user:pass@127.0.0.1:3425/v1/magpie/quotas')).toThrow('unsafe_gateway_url');
  });

  test('filters out Claude/Anthropic and 5-hour windows, keeping only non-Claude 7-day weekly quotas', () => {
    const sample = [
      {
        provider: 'claude',
        name: 'Claude Max',
        readAt: timestamp,
        windows: [
          { name: '5 hours', used_percent: 45, resetsAt: later },
          { name: '7 days', used_percent: 36, resetsAt: later }
        ]
      },
      {
        provider: 'anthropic-proxy',
        name: 'Work Plan',
        readAt: timestamp,
        windows: [{ name: 'weekly', used_percent: 50, resetsAt: later }]
      },
      {
        provider: 'codex',
        name: 'Codex Office',
        readAt: timestamp,
        windows: [
          { name: '5 hours', remaining_percent: 90, resetsAt: later },
          { name: '7 days', remaining_percent: 36, resetsAt: later }
        ]
      },
      {
        provider: 'kimi-code',
        name: 'Kimi Dev',
        readAt: timestamp,
        windows: [
          { name: '5h', used: 20, limit: 100, resetsAt: later },
          { name: 'weekly', used: 25, limit: 100, resetsAt: later }
        ]
      }
    ];

    const out = extractMagpieWeeklyQuotas(sample, 'local-magpie', 'salt-1', later);
    expect(out).toHaveLength(2);
    expect(out.map(q => q.provider)).toEqual(['codex', 'kimi-code']);
    expect(out[0]).toMatchObject({
      provider: 'codex',
      pool_id: 'magpie_codex',
      window_minutes: 10080,
      used_bps: 6400,
      resets_at_utc: later,
      source_as_of_utc: timestamp
    });
    expect(out[1]).toMatchObject({
      provider: 'kimi-code',
      pool_id: 'magpie_kimi-code',
      window_minutes: 10080,
      used_bps: 2500
    });
    expect(out[0]!.account_ref).toMatch(/^gw_[a-f0-9]{16}$/);
    expect(JSON.stringify(out)).not.toContain('Codex Office');
    expect(JSON.stringify(out).toLowerCase()).not.toContain('claude');
    expect(JSON.stringify(out).toLowerCase()).not.toContain('anthropic');

    // Batch validator must reject any manually forged Claude quota entry.
    const badBatch = seal({
      source_id: 'src-1',
      source_epoch: 1,
      batch_id: crypto.randomUUID(),
      source_as_of_utc: later,
      coverage: { coverage_seq: '1', coverage_start_utc: timestamp, coverage_end_utc: later, known_gap: false, caught_up: true },
      events: [],
      weekly_quota_snapshots: [{
        provider: 'claude',
        account_ref: 'gw_1234',
        pool_id: 'magpie_claude',
        window_minutes: 10080,
        used_bps: 1000,
        resets_at_utc: later,
        source_as_of_utc: timestamp
      }]
    });
    expect(() => assertSafeBatch(badBatch, 'src-1')).toThrow('unsafe_batch');
  });

  test('pseudonymizes distinct accounts sharing the same gateway provider and plan name', () => {
    const users = ['first@example.test', 'second@example.test'];
    const sample = users.map(user => ({
      user: ` ${user} `,
      provider: 'codex',
      name: 'Codex Office',
      readAt: timestamp,
      windows: [{ name: 'weekly', used_percent: 10, resetsAt: later }]
    }));
    const out = extractMagpieWeeklyQuotas(sample, 'local-magpie', 'salt-1', later);
    const refs = out.map(q => q.account_ref);
    expect(refs).toHaveLength(2);
    expect(new Set(refs).size).toBe(2);
    for (const ref of refs) expect(ref).toMatch(/^gw_[a-f0-9]{16}$/);
    expect(JSON.stringify(out)).not.toContain('@example.test');
    expect(extractMagpieWeeklyQuotas(
      sample.map(item => ({ ...item, user: item.user.trim() })), 'local-magpie', 'salt-1', later
    ).map(q => q.account_ref)).toEqual(refs);
  });

  test('reads ?kept=1 with optional token from loopback Magpie server and degrades gracefully when offline', async () => {
    const root = sandbox(); cleanups.push(root.cleanup);
    let seenUrl = '';
    let seenAuth: string | undefined;
    const baseUrl = await startMockMagpie((url, auth) => {
      seenUrl = url;
      seenAuth = auth;
      return {
        body: [
          {
            provider: 'kimi',
            name: 'Kimi Member',
            readAt: timestamp,
            windows: [{ window: '7d', remaining_percent: 72.5, resetsAt: later }]
          }
        ]
      };
    });

    write(join(root.directory, 'gateways.json'), JSON.stringify({
      gateways: [{ kind: 'magpie', name: 'my-magpie', url: baseUrl, token: 'example-magpie-token' }]
    }));

    const live = await readLocalGatewayQuotas(root.directory, 'salt-2', later);
    expect(live.warnings).toEqual([]);
    expect(seenUrl).toBe('/v1/magpie/quotas?kept=1');
    expect(seenAuth).toBe('Bearer example-magpie-token');
    expect(live.snapshots).toHaveLength(1);
    expect(live.snapshots[0]).toMatchObject({ provider: 'kimi', used_bps: 2750, window_minutes: 10080 });

    // Offline / non-200 gateway returns warnings without throwing.
    const errUrl = await startMockMagpie(() => ({ status: 503, body: { error: 'busy' } }));
    write(join(root.directory, 'gateways.json'), JSON.stringify({
      gateways: [{ kind: 'magpie', name: 'offline-magpie', url: errUrl }]
    }));
    const down = await readLocalGatewayQuotas(root.directory, 'salt-2', later);
    expect(down.snapshots).toEqual([]);
    expect(down.warnings[0]).toContain('gateway_unreachable:offline-magpie');
  });

  test('syncs Magpie 7-day quotas into Relay /v1/usage/weekly without re-uploading unchanged values', async () => {
    const root = sandbox(); cleanups.push(root.cleanup);
    const db = openDb(':memory:', true); cleanups.push(() => db.close());
    const now = Math.floor(Date.now() / 1000) * 1000;
    const clock = () => now;
    const first = initialize(db, now);
    const admin = authenticate(db, `Bearer ${first.admin_token}`, now);
    const relayServer = createRelayServer(db, clock);
    relayServer.listen(0, '127.0.0.1');
    await once(relayServer, 'listening');
    cleanups.push(() => new Promise<void>((resolve, reject) => {
      relayServer.close(err => (err ? reject(err) : resolve()));
      relayServer.closeAllConnections();
    }));
    const relayUrl = `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}`;

    const observed = new Date(now - 60_000).toISOString();
    const resetAt = new Date(now + 4 * 86_400_000).toISOString();
    const magpieUrl = await startMockMagpie(() => ({
      body: {
        quotas: [
          {
            provider: 'claude',
            name: 'Skip Claude',
            readAt: observed,
            windows: [{ name: '7 days', remaining_percent: 64, resetsAt: resetAt }]
          },
          {
            provider: 'chatgpt',
            name: 'Plus Plan',
            readAt: observed,
            windows: [{ name: 'weekly', remaining_percent: 42, resetsAt: resetAt }]
          }
        ]
      }
    }));

    const pair = createPair(db, admin, { scope: 'usage:write:self' }, now);
    await runCli(['init', '--relay', relayUrl, '--pair-code', pair.pair_code, '--device-label', 'GW Host', '--sources', 'kimi-code'], root);
    write(join(root.directory, 'gateways.json'), JSON.stringify({
      gateways: [{ kind: 'magpie', name: 'local-magpie', url: magpieUrl }]
    }));

    const dry = await runCli(['scan', '--dry-run'], root);
    expect(dry).toMatchObject({
      weekly_quota_snapshots: [expect.objectContaining({ provider: 'chatgpt', pool_id: 'magpie_chatgpt', used_bps: 5800 })]
    });

    await runCli(['sync', '--once'], root);
    const readPair = createPair(db, admin, { scope: 'usage:read' }, now);
    const reader = redeem(db, {
      pair_code: readPair.pair_code,
      scope: 'usage:read',
      installation_id: crypto.randomUUID(),
      device_label: 'Reader'
    }, now);
    const weeklyRes = await fetch(`${relayUrl}/v1/usage/weekly?days=7`, { headers: { Authorization: `Bearer ${reader.token}` } });
    expect(weeklyRes.status).toBe(200);
    const weeklyJson = await weeklyRes.json() as { weekly_quota_snapshots: Array<Record<string, unknown>> };
    expect(weeklyJson.weekly_quota_snapshots).toHaveLength(1);
    expect(weeklyJson.weekly_quota_snapshots[0]).toMatchObject({
      provider: 'chatgpt',
      pool_id: 'magpie_chatgpt',
      used_bps: 5800,
      stale: false
    });
  }, 20_000);
});
