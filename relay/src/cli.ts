#!/usr/bin/env node
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { authenticate, createPair, listPrincipals, revoke } from './auth.ts';
import { bad, Fault } from './contract.ts';
import { initialize, openDb, schemaVersion, version } from './db.ts';
import { DatabaseSync } from 'node:sqlite';
import { filePermissions } from './permissions.ts';

export function runRelay(args: string[], env: NodeJS.ProcessEnv = process.env, now = Date.now()): object {
  const [command, sub, ...rest] = args;
  const file = resolve(env.RELAY_DB ?? 'state/relay.sqlite');
  if (command === 'init' && !sub) {
    using db = openDb(file, true);
    return initialize(db, now);
  }
  if (command === 'doctor' && !sub) {
    if (!lstatSync(file).isFile()) return bad();
    using db = new DatabaseSync(file, { readOnly: true });
    const schema_version = version(db);
    const sqlite_ok = db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok';
    const file_permissions = filePermissions(file);
    const initialized = schema_version === schemaVersion && Boolean(db.prepare('SELECT 1 FROM workspaces LIMIT 1').get());
    return { ok: initialized && sqlite_ok && ['owner_only', 'owner_and_system'].includes(file_permissions), sqlite_ok, initialized,
      schema_version, expected_schema_version: schemaVersion, file_permissions };
  }
  using db = openDb(file);
  const principal = authenticate(db, `Bearer ${env.RELAY_ADMIN_TOKEN ?? ''}`, now);
  if (command === 'principal' && sub === 'list' && !rest.length) return { principals: listPrincipals(db, principal) };
  if (command === 'principal' && sub === 'revoke' && rest.length === 1) return revoke(db, principal, rest[0], now);
  if (command === 'pair' && sub === 'create') {
    const values: Record<string, unknown> = {};
    const supported = new Map([['--scope', 'scope'], ['--source-id', 'source_id'], ['--label', 'label'],
      ['--ttl-minutes', 'ttl_minutes'], ['--credential-ttl-days', 'credential_ttl_days']]);
    for (let index = 0; index < rest.length; index += 2) {
      const field = supported.get(rest[index] ?? ''), value = rest[index + 1];
      if (!field || !value || value.startsWith('--') || field in values) return bad();
      values[field] = field.includes('ttl') ? Number(value) : value;
    }
    return createPair(db, principal, values, now);
  }
  return bad();
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = runRelay(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if ('ok' in result && result.ok === false) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Fault ? error.message : 'relay_cli_failed'}\n`);
    process.exitCode = 1;
  }
}
