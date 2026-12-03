import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tempRoot = fileURLToPath(new URL('../.test-state/', import.meta.url));
export const timestamp = '2025-03-09T18:00:00.123456789Z';
export const later = '2025-03-09T19:00:00.123456789Z';
export const poison = ['SECRET_PROMPT_TEXT', 'C:\\Users\\secret\\path', 'sk-example-fixture', 'private@example.test'] as const;
export const poisonData = { prompt: poison[0], cwd: poison[1], api_key: poison[2], email: poison[3], title: poison[0] };

export function sandbox() {
  mkdirSync(tempRoot, { recursive: true });
  const base = mkdtempSync(join(tempRoot, 'fixture-'));
  return { base, directory: join(base, 'state'), home: join(base, 'home'), cleanup() {
    if (!/^fixture-[a-z0-9]+$/i.test(relative(resolve(tempRoot), resolve(base)))) throw new Error('unexpected_fixture_path');
    rmSync(base, { recursive: true, force: true });
  } };
}

export function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o600 });
}
export const jsonl = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
export const append = (path: string, ...rows: unknown[]) => appendFileSync(path, jsonl(...rows));

export function cageFixture(input = 10, updated_at = timestamp) {
  return { snapshot: { timezone: 'America/New_York', updated_at, ...poisonData, days: [
    { date: '2025-03-09', model: 'claude-sonnet-4-6', source: poison[3], client: poison[1],
      input_tokens: input, output_tokens: 3, cache_read_input_tokens: 2, cache_creation_input_tokens: 1, requests: 2, ...poisonData },
  ] } };
}

export const turn = (model = 'gpt-5', id = 'turn-one') => ({
  type: 'turn_context', payload: { model, turn_id: id, ...poisonData }, ...poisonData,
});
export function token(ordinal: number, includes: boolean, total?: number, at = timestamp) {
  return { type: 'event_msg', ordinal, timestamp: at, ...poisonData, payload: { type: 'token_count', ...poisonData,
    info: { last_token_usage: { input_tokens: 20, cached_input_tokens: 5, cache_write_input_tokens: 3,
      output_tokens: 10, reasoning_output_tokens: 4 }, last_usage_includes_reasoning: includes,
      ...(total === undefined ? {} : { total_token_usage: { total_tokens: total } }) } } };
}

export const quotaFixture = (at: string, resetSeconds: number, usedPercent = 17.25, windowMinutes = 10080) => ({
  type: 'event_msg', timestamp: at, ...poisonData,
  payload: { type: 'token_count', info: null, ...poisonData, rate_limits: {
    ...poisonData, limit_id: 'codex', primary: { window_minutes: 300, used_percent: 98, resets_at: resetSeconds },
    secondary: { ...poisonData, window_minutes: windowMinutes, used_percent: usedPercent, resets_at: resetSeconds },
  } },
});

export const kimiFixture = (model = 'kimi-k2.5', time: string | number = timestamp) => ({
  time, ...poisonData, message: { type: 'StatusUpdate', payload: { model, agentId: poison[3], usageScope: 'agent',
    usage: { inputOther: 7, output: 6, inputCacheRead: 5, inputCacheCreation: 4 }, ...poisonData } },
});

export const claudeFixture = (output = 8, at = timestamp) => ({
  timestamp: at, requestId: 'request-A', ...poisonData,
  message: { id: 'message-A', model: 'claude-opus-4-6', content: [poisonData], usage: {
    input_tokens: 11, output_tokens: output, cache_read_input_tokens: 2, cache_creation_input_tokens: 4 } },
});
