import { existsSync, mkdirSync, openSync, closeSync, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { digest, iso, secret, fail } from './contract.ts';
import { randomUUID } from 'node:crypto';

const migrations = [
  `CREATE TABLE workspaces (workspace_id TEXT PRIMARY KEY, created_at_utc TEXT NOT NULL) STRICT;
   CREATE TABLE sources (
     source_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces,
     active_epoch INTEGER, staging_epoch INTEGER, last_issued_epoch INTEGER NOT NULL DEFAULT 0,
     device_label TEXT NOT NULL, last_success_at_utc TEXT, coverage_seq TEXT, coverage_digest TEXT,
     coverage_start_utc TEXT, coverage_end_utc TEXT, coverage_status TEXT NOT NULL DEFAULT 'known_gap',
     sync_issue TEXT, last_attempt_at_utc TEXT
   ) STRICT;
   CREATE TABLE principals (
     principal_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces, token_hash TEXT NOT NULL UNIQUE,
     scope TEXT NOT NULL CHECK (scope IN ('usage:write:self','usage:read','pair:admin')),
     allowed_source_id TEXT REFERENCES sources, installation_id TEXT UNIQUE, label TEXT NOT NULL,
     created_at_utc TEXT NOT NULL, expires_at_utc TEXT, revoked_at_utc TEXT,
     CHECK ((scope = 'usage:write:self') = (allowed_source_id IS NOT NULL))
   ) STRICT;
   CREATE UNIQUE INDEX one_writer ON principals(allowed_source_id) WHERE scope='usage:write:self' AND revoked_at_utc IS NULL;
   CREATE TABLE pairing_codes (
     code_hash TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces,
     issuer_id TEXT NOT NULL REFERENCES principals, grant_scope TEXT NOT NULL,
     allowed_source_id TEXT, label TEXT, expires_at_utc TEXT NOT NULL, consumed_at_utc TEXT, credential_ttl_days INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE source_epochs (
     source_id TEXT NOT NULL REFERENCES sources, source_epoch INTEGER NOT NULL, rebuild_id TEXT NOT NULL,
     base_epoch INTEGER, state TEXT NOT NULL CHECK (state IN ('staging','active','retired','aborted')),
     next_page INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(source_id, source_epoch), UNIQUE(source_id, rebuild_id)
   ) STRICT;
   CREATE TABLE ingest_batches (
     source_id TEXT NOT NULL, source_epoch INTEGER NOT NULL, batch_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
     receipt_json TEXT NOT NULL, committed_at_utc TEXT NOT NULL, PRIMARY KEY(source_id, source_epoch, batch_id),
     FOREIGN KEY(source_id, source_epoch) REFERENCES source_epochs
   ) STRICT;
   CREATE TABLE event_versions (
     source_id TEXT NOT NULL, source_epoch INTEGER NOT NULL, event_id TEXT NOT NULL, source_seq TEXT NOT NULL,
     event_hash TEXT NOT NULL, PRIMARY KEY(source_id,source_epoch,event_id,source_seq),
     FOREIGN KEY(source_id,source_epoch) REFERENCES source_epochs
   ) STRICT;
   CREATE TABLE usage_events (
     source_id TEXT NOT NULL, source_epoch INTEGER NOT NULL, event_id TEXT NOT NULL, source_seq TEXT NOT NULL,
     op TEXT NOT NULL CHECK (op IN ('upsert','delete')), occurred_at_utc TEXT, source_as_of_utc TEXT NOT NULL,
     received_at_utc TEXT NOT NULL, clock_status TEXT NOT NULL CHECK (clock_status IN ('ok','suspect_clock')),
     event_json TEXT NOT NULL, PRIMARY KEY(source_id,source_epoch,event_id),
     FOREIGN KEY(source_id,source_epoch) REFERENCES source_epochs
   ) STRICT;
   CREATE INDEX usage_suspect ON usage_events(source_id,source_epoch) WHERE clock_status='suspect_clock';
   CREATE INDEX usage_event_time ON usage_events(source_id,source_epoch,occurred_at_utc) WHERE op='upsert';
   CREATE TABLE usage_buckets_derived (
     source_id TEXT NOT NULL, source_epoch INTEGER NOT NULL, bucket_hour_utc TEXT NOT NULL, provider TEXT NOT NULL,
     account_ref TEXT NOT NULL, service_kind TEXT NOT NULL, served_model TEXT NOT NULL, totals_json TEXT NOT NULL,
     PRIMARY KEY(source_id,source_epoch,bucket_hour_utc,provider,account_ref,service_kind,served_model),
     FOREIGN KEY(source_id,source_epoch) REFERENCES source_epochs
   ) STRICT;
   CREATE TABLE usage_allocations (
     allocation_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces, subscription_id TEXT NOT NULL,
     account_ref TEXT NOT NULL, service_kind TEXT NOT NULL, effective_from_utc TEXT NOT NULL, effective_to_utc TEXT,
     CHECK (effective_to_utc IS NULL OR effective_from_utc < effective_to_utc),
     UNIQUE(workspace_id,subscription_id,account_ref,service_kind,effective_from_utc)
   ) STRICT;
   CREATE INDEX allocation_match ON usage_allocations(workspace_id,account_ref,service_kind,effective_from_utc);`,
  `CREATE TABLE weekly_quota_snapshots (
     workspace_id TEXT NOT NULL REFERENCES workspaces, provider TEXT NOT NULL,
     account_ref TEXT NOT NULL, pool_id TEXT NOT NULL,
     window_minutes INTEGER NOT NULL CHECK (window_minutes = 10080),
     used_bps INTEGER NOT NULL CHECK (used_bps BETWEEN 0 AND 10000),
     resets_at_utc TEXT NOT NULL, source_as_of_utc TEXT NOT NULL, received_at_utc TEXT NOT NULL,
     last_source_id TEXT NOT NULL REFERENCES sources(source_id),
     PRIMARY KEY(workspace_id,provider,account_ref,pool_id)
   ) STRICT;`,
];
export const schemaVersion = migrations.length;
export function transaction<Result>(db: DatabaseSync, action: () => Result, readOnly = false): Result {
  db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function version(db: DatabaseSync) { return Number(db.prepare('PRAGMA user_version').get()?.user_version); }
export function openDb(file: string, create = false) {
  if (create && file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if (!existsSync(file)) {
      try { closeSync(openSync(file, 'wx', 0o600)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
  }
  if (file !== ':memory:' && !lstatSync(file).isFile()) fail(500, 'invalid_database_file');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF;');
  if (!create && version(db) !== schemaVersion) { db.close(); fail(503, 'schema_version_mismatch'); }
  return db;
}
export function initialize(db: DatabaseSync, now: number) {
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  return transaction(db, () => {
    const current = version(db);
    if (current > schemaVersion) fail(503, 'schema_too_new');
    migrations.slice(current).forEach((sql, index) => db.exec(`${sql}\nPRAGMA user_version=${current + index + 1}`));
    const time = iso(now);
    const workspace = db.prepare('INSERT OR IGNORE INTO workspaces VALUES (?,?)').run('default', time);
    if (!workspace.changes) return { workspace_id: 'default', schema_version: schemaVersion, initialized: false };
    const token = secret(), principal_id = randomUUID();
    db.prepare(`INSERT INTO principals(principal_id,workspace_id,token_hash,scope,label,created_at_utc) VALUES (?,?,?,?,?,?)`)
      .run(principal_id, 'default', digest(token), 'pair:admin', 'bootstrap-admin', time);
    return { workspace_id: 'default', schema_version: schemaVersion, initialized: true, principal_id, admin_token: token };
  });
}
