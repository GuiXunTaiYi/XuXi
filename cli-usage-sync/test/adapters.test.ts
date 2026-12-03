import { appendFileSync, constants, linkSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { blankCodex, cage, claude, codex, codexWeeklyQuota, kimi } from '../src/adapters.ts';
import { allowedLogPath, completeLines, openLog, readFlags } from '../src/logs.ts';
import { loadPricing, project, sha256 } from '../src/usage.ts';
import { cageFixture, claudeFixture, kimiFixture, later, poison, quotaFixture, sandbox, timestamp, token, turn, write } from './fixtures.ts';

let cleanup: (() => void) | undefined;
afterEach(() => { cleanup?.(); cleanup = undefined; });
const salt = 'synthetic-salt';
const line = { pathHash: sha256('nested/fixture.jsonl'), offset: 19, lineNumber: 4, salt };

describe('desktop usage adapters', () => {
  test('Cage associates the daily snapshot with the source timezone and deterministic identifier', () => {
    const gap = () => { throw new Error('unexpected_gap'); };
    const first = cage(cageFixture(), salt, gap).events[0]!;
    const second = cage(cageFixture(15, later), salt, gap).events[0]!;
    expect(first.id).toBe(sha256(`claude-cage:2025-03-09:claude-sonnet-4-6:${poison[3]}:${poison[1]}`));
    expect(first).toMatchObject({ at: '2025-03-09T05:00:00.000000000Z', revision: timestamp, amounts: {
      input_uncached: '10', output_tokens: '3', cache_read: '2', cache_write_5m: '1', request_count: '2' } });
    expect(second).toMatchObject({ id: first.id, revision: later, amounts: { input_uncached: '15' } });
  });

  test('Codex splits included/excluded reasoning and deduplicates repeat token_count totals', () => {
    const context = blankCodex();
    expect(codex({ type: 'session_meta', payload: { model: 'gpt-5' } }, context, line)).toBeUndefined();
    const start = codex(token(1, true, 40), context, line);
    expect(start).toMatchObject({ id: sha256(`codex:${line.pathHash}:1:${timestamp}`), model: { ref: 'gpt-5' },
      amounts: { input_uncached: '12', cache_read: '5', cache_write_5m: '3', output_tokens: '6', reasoning_tokens: '4' } });
    expect(codex(token(2, true, 40), context, line)).toBeUndefined();
    expect(codex(token(3, true, 40, later), context, line)).toBeUndefined();
    expect(codex(token(4, true), context, line)).toBeUndefined();
    codex(turn('gpt-5-mini', 'turn-two'), context, line);
    const next = codex(token(5, false, 70, later), context, line);
    expect(next).toMatchObject({ model: { ref: 'gpt-5-mini' }, amounts: { output_tokens: '10', reasoning_tokens: '4' } });
    expect(codex({ ...token(6, true, 80), type: 'response_item' }, context, line)).toBeUndefined();
    expect(codex({ type: 'event_msg', payload: { type: 'token_count', info: null } }, context, line)).toBeUndefined();
  });

  test('Codex weekly quota comes from secondary, including quota-only rows', () => {
    const utcReset = Math.floor(Date.parse(later) / 1000);
    const fixture = quotaFixture(timestamp, utcReset, 17.255);
    expect(codexWeeklyQuota(fixture)).toEqual({
      provider: 'codex', account_ref: 'codex-unidentified', pool_id: 'codex', window_minutes: 10080,
      used_bps: 1726, resets_at_utc: '2025-03-09T19:00:00.000000000Z', source_as_of_utc: timestamp,
    });
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, 100))).toMatchObject({ used_bps: 10000 });
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, 0))).toMatchObject({ used_bps: 0 });
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, 100.1))).toBeUndefined();
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, -1))).toBeUndefined();
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, NaN))).toBeUndefined();
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, 90, 300))).toBeUndefined();
    expect(codexWeeklyQuota(quotaFixture(timestamp, utcReset, 90, 1440))).toBeUndefined();
    fixture.payload.rate_limits.secondary.window_minutes = 300;
    expect(codexWeeklyQuota(fixture)).toBeUndefined();
    const { secondary, ...primaryOnly } = fixture.payload.rate_limits;
    expect(codexWeeklyQuota({ ...fixture, payload: { ...fixture.payload, rate_limits: primaryOnly } })).toBeUndefined();
    expect(codexWeeklyQuota({ ...fixture, payload: { ...fixture.payload,
      rate_limits: { ...primaryOnly, secondary: { ...secondary, window_minutes: 10080, resets_at: '2025-03-09T14:00:00-05:00' } }
    } })).toMatchObject({ resets_at_utc: '2025-03-09T19:00:00.000000000Z' });
  });

  test('Kimi uses byte offset and recorded time across different wire envelopes', () => {
    const row = kimi(kimiFixture(), line);
    expect(row).toMatchObject({ id: sha256(`kimi-code:${line.pathHash}:19:${timestamp}`),
      at: timestamp, model: { ref: 'kimi-k2.5' },
      amounts: { input_uncached: '7', cache_read: '5', cache_write_5m: '4', output_tokens: '6' } });
    const unix = 1741543200.123;
    expect(kimi(kimiFixture(poison[1], unix), line)?.at).toBe('2025-03-09T18:00:00.123000000Z');
    expect(kimi({ usage: null }, line)).toBeUndefined();
  });

  test('Claude Code pairs request and message IDs independently of the project log and timestamp', () => {
    const first = claude(claudeFixture(), line);
    const replay = claude(claudeFixture(10, later), { ...line, pathHash: sha256('elsewhere.jsonl'), offset: 21 });
    expect(first).toMatchObject({ amounts: { input_uncached: '11', cache_read: '2', cache_write_5m: '4', output_tokens: '8' } });
    expect(replay?.id).toBe(first?.id);
    expect(claude({ ...claudeFixture(), requestId: 'request-B' }, line)?.id).not.toBe(first?.id);
    expect(claude({ message: { content: poison[0] } }, line)).toBeUndefined();
  });

  test('offline pricing keeps missing rates unknown and rounds sums using integer arithmetic', () => {
    const root = sandbox(); cleanup = root.cleanup;
    const path = join(root.base, 'pricing.json');
    const row = kimi(kimiFixture(poison[0]), line)!;
    expect(project(row, loadPricing(path, salt), later, '1')).toMatchObject({ pricing_status: 'unpriced', cost_micro_usd: null });
    write(path, JSON.stringify({ version: poison[2], models: { [poison[0]]: {
      input_uncached: '200000', output_tokens: '200000', cache_read: '200000', cache_write_5m: '200000',
    } } }));
    const priced = project(row, loadPricing(path, salt), later, '1');
    expect(priced).toMatchObject({ pricing_status: 'priced', cost_micro_usd: '4' });
    expect(priced.served_model).toMatch(/^model_[a-f0-9]{64}$/);
    for (const value of poison) expect(JSON.stringify(priced)).not.toContain(value);
  });
});

describe('log read guard', () => {
  test.each(['auth.json', 'config.toml', 'credentials', 'token', '.env', '.p12', 'key'])('refuses %s in file or parent paths', async name => {
    const root = sandbox(); cleanup = root.cleanup;
    for (const rel of [`nest/${name.toUpperCase()}.jsonl`, `${name}/ordinary.jsonl`]) {
      write(join(root.base, rel), poison[0]);
      expect(allowedLogPath(rel, 'codex')).toBe(false);
      await expect(openLog(root.base, rel, 'codex')).rejects.toThrow('unsafe_log_path');
    }
    expect(allowedLogPath('token-usage.json', 'claude-cage')).toBe(true);
    expect(allowedLogPath('token-usage.json', 'codex')).toBe(false);
    expect(allowedLogPath('token-folder/token-usage.json', 'claude-cage')).toBe(false);
  });

  test('opens with read-only access, allows a concurrent append, and only yields full UTF-8 lines', async () => {
    const root = sandbox(); cleanup = root.cleanup;
    const path = join(root.base, 'session.jsonl');
    const first = '{"text":"含\u{1f680}"}\r\n', partial = '{"x":';
    write(path, first + partial);
    expect(readFlags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND)).toBe(constants.O_RDONLY);
    const firstOpen = await openLog(root.base, 'session.jsonl', 'codex');
    try {
      await expect(firstOpen.file.write(Buffer.from('changed'))).rejects.toThrow();
      const initial = [];
      for await (const part of completeLines(firstOpen.file, 0, firstOpen.size)) initial.push(part);
      expect(initial).toEqual([{ offset: 0, next: Buffer.byteLength(first), line: first.slice(0, -1) }]);
      appendFileSync(path, '1}\n');
      expect(readFileSync(path, 'utf8')).toBe(first + partial + '1}\n');
    } finally { await firstOpen.file.close(); }
    const second = await openLog(root.base, 'session.jsonl', 'codex');
    try {
      const rest = [];
      for await (const part of completeLines(second.file, Buffer.byteLength(first), second.size)) rest.push(part.line);
      expect(rest).toEqual(['{"x":1}']);
    } finally { await second.file.close(); }
  });

  test('rejects traversal, hard links and directory reparse points before consuming content', async () => {
    const root = sandbox(); cleanup = root.cleanup;
    const sessions = join(root.base, 'sessions');
    const blocked = join(root.base, 'credentials');
    mkdirSync(sessions);
    mkdirSync(blocked);
    const target = join(blocked, 'hidden.jsonl');
    write(target, poison[2]);
    linkSync(target, join(sessions, 'ordinary.jsonl'));
    symlinkSync(blocked, join(sessions, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(openLog(sessions, '../credentials/hidden.jsonl', 'codex')).rejects.toThrow('unsafe_log_path');
    await expect(openLog(sessions, 'ordinary.jsonl', 'codex')).rejects.toThrow('unsafe_log_path');
    await expect(openLog(sessions, 'alias/hidden.jsonl', 'codex')).rejects.toThrow('unsafe_log_path');
  });
});
