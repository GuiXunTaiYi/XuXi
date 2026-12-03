import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { amounts, isDecimal, isModelRef, sha256, utc } from './usage.ts';
import type { CcSwitchService, Observation } from './usage.ts';

const appServices: ReadonlyMap<string, CcSwitchService> = new Map([
  ['codex', 'codex'], ['kimi', 'kimi-code'], ['agy', 'agy'], ['opencode', 'opencode'], ['dsh', 'dsh'], ['zcode', 'zcode'],
]);
const select = `SELECT request_id, app_type, model, input_tokens, output_tokens, cache_read_tokens,
  cache_creation_tokens, input_token_semantics, total_cost_usd, created_at FROM proxy_request_logs`;
const overlapMs = 300_000;
const millisecondsThreshold = 1_000_000_000_000;
export const ccSwitchCheckpoint = '__cc_switch__';
export type CcSwitchState = {
  source: 'cc-switch'; identity: string; last_created_at: number; last_request_id: string;
};

function withDatabase<T>(home: string, action: (db: DatabaseSync, identity: string) => T): T {
  const path = process.env.SUBPULSE_CC_SWITCH_DB ?? join(home, '.cc-switch', 'cc-switch.db');
  const info = lstatSync(path, { bigint: true });
  if (!info.isFile()) throw new Error('cc_switch_unavailable');
  const identity = sha256(`${path}:${info.dev}:${info.ino}:${info.birthtimeNs}`);
  using db = new DatabaseSync(path, { readOnly: true });
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000;');
  return action(db, identity);
}

export function ccSwitchAvailable(home: string) {
  try {
    return withDatabase(home, db => {
      const probe = db.prepare(`${select} LIMIT 1`);
      probe.setReadBigInts(true);
      probe.get();
      return true;
    });
  } catch { return false; }
}

function microUsd(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null;
  const match = /^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(String(value).trim());
  if (!match) return null;
  const integer = (match[1] ?? '').replace(/^0+/, '');
  const fraction = match[2] ?? match[3] ?? '';
  if ((!integer && !/[1-9]/.test(fraction)) || integer.length > 34) return null;
  // Round once, to the nearest micro-USD, with decimal ties rounded up.
  const micro = BigInt((integer || '0') + fraction.slice(0, 6).padEnd(6, '0')) +
    (fraction.length > 6 && fraction[6]! >= '5' ? 1n : 0n);
  const converted = micro.toString();
  return isDecimal(converted) ? converted : null;
}

const integer = (value: unknown) => typeof value === 'bigint' ? value : 0n;
const nonnegative = (value: bigint) => value > 0n ? value : 0n;
const requestAfter = (left: string, right: string) => Buffer.compare(Buffer.from(left), Buffer.from(right)) > 0;

export function readCcSwitch(home: string, salt: string, limit: number, previous?: CcSwitchState) {
  try {
    return withDatabase(home, (db, identity) => {
      let cursor = previous?.identity === identity ? previous : undefined;
      const from = cursor ? cursor.last_created_at - overlapMs : -62_167_219_200_000;
      const statement = db.prepare(`${select}
        WHERE (created_at BETWEEN ? AND ?) OR (created_at BETWEEN ? AND ?)
        ORDER BY created_at, request_id`);
      statement.setReadBigInts(true);
      const rows: Observation[] = [];
      let gap = false;
      for (const row of statement.iterate(Math.ceil(from / 1000), Math.min(millisecondsThreshold, Math.floor(limit / 1000)),
        Math.max(millisecondsThreshold + 1, from), limit)) {
        const service = typeof row.app_type === 'string' ? appServices.get(row.app_type) : undefined;
        const storedAt = Number(row.created_at);
        const time = storedAt > millisecondsThreshold ? storedAt : storedAt * 1000;
        if (!Number.isSafeInteger(time) || typeof row.request_id !== 'string' || !row.request_id) {
          if (service) gap = true;
          continue;
        }
        const at = utc(time);
        if (at.length !== 30) { gap = true; continue; }
        if (!cursor || time > cursor.last_created_at ||
            (time === cursor.last_created_at && requestAfter(row.request_id, cursor.last_request_id))) {
          cursor = { source: 'cc-switch', identity, last_created_at: time, last_request_id: row.request_id };
        }
        if (!service) continue;
        const input = integer(row.input_tokens), read = integer(row.cache_read_tokens);
        const uncached = nonnegative(row.input_token_semantics === 1n ? input - read : input);
        rows.push({ source: 'cc-switch', id: sha256(`${salt}:ccswitch:${row.request_id}`), service, at, revision: at,
          servedModel: typeof row.model === 'string' && isModelRef(row.model) ? row.model : 'unknown',
          amounts: amounts(uncached, nonnegative(read), nonnegative(integer(row.cache_creation_tokens)), nonnegative(integer(row.output_tokens))),
          reportedCost: microUsd(row.total_cost_usd) });
      }
      return { rows, cursor, gap };
    });
  } catch { return undefined; }
}
