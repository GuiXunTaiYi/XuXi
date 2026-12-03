import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fail } from './usage.ts';
import type { Source } from './usage.ts';
import type { Connection } from './protocol.ts';

const dbFile = 'sync.sqlite';
const stateFiles = [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, `${dbFile}-journal`, 'pricing.json', 'gateways.json'];
const notFound = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export function stateDirectory(env: NodeJS.ProcessEnv) {
  const parent = process.platform === 'win32' ? env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    : env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  const directory = resolve(env.SUBPULSE_CLI_SYNC_HOME ?? join(parent, 'subpulse-cli-usage-sync'));
  function inspect(value: string) {
    for (let path = value;; path = dirname(path)) {
      if (existsSync(join(path, '.git'))) return fail('state_directory_inside_repository');
      if (dirname(path) === path) return;
    }
  }
  inspect(directory);
  for (let path = directory;; path = dirname(path)) {
    if (existsSync(path)) { inspect(realpathSync(path)); break; }
    if (dirname(path) === path) break;
  }
  return directory;
}

const windowsAcl = `
$ErrorActionPreference='Stop'
$dir=$env:SUBPULSE_CLI_PRIVATE_DIR
$paths=ConvertFrom-Json $env:SUBPULSE_CLI_PRIVATE_FILES
$own=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
if ($env:SUBPULSE_CLI_PRIVATE_FRESH -eq '1') {
  $acl=[IO.Directory]::GetAccessControl($dir)
  $acl.SetAccessRuleProtection($true,$false)
  foreach ($rule in @($acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))) { $acl.RemoveAccessRuleSpecific($rule) }
  foreach ($id in @($own,$system)) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  }
  [IO.Directory]::SetAccessControl($dir,$acl)
}
foreach($path in (@($dir) + @($paths))) {
  if (!(Test-Path -LiteralPath $path)) { continue }
  $acl=if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
  if ($path -eq $dir -and !$acl.AreAccessRulesProtected) { exit 1 }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $own.Value) { exit 1 }
  foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -ne $own.Value -and $rule.IdentityReference.Value -ne $system.Value) { exit 1 }
  }
}`;

export function secureDir(directory: string, create: boolean) {
  let fresh = false;
  if (create && !existsSync(directory)) {
    mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
    try { mkdirSync(directory, { mode: 0o700 }); fresh = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const files = stateFiles.map(name => join(directory, name));
  for (const path of [directory, ...files]) {
    let entry;
    try { entry = lstatSync(path); }
    catch (error) {
      if (notFound(error) && path !== directory) continue;
      if (notFound(error)) return fail('not_initialized');
      throw error;
    }
    if (entry.isSymbolicLink() || (path === directory ? !entry.isDirectory() : !entry.isFile() || entry.nlink !== 1))
      return fail('unsafe_state_path');
    if (process.platform !== 'win32' && (entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0))
      return fail('unsafe_state_permissions');
  }
  if (process.platform === 'win32') {
    try {
      execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(windowsAcl, 'utf16le').toString('base64')],
        { env: { ...process.env, SUBPULSE_CLI_PRIVATE_DIR: directory, SUBPULSE_CLI_PRIVATE_FILES: JSON.stringify(files),
          SUBPULSE_CLI_PRIVATE_FRESH: fresh ? '1' : '0' }, windowsHide: true, stdio: 'ignore', timeout: 10_000 });
    } catch { return fail('unsafe_state_permissions'); }
  }
}

export function tx<T>(db: DatabaseSync, action: () => T, readOnly = false) {
  db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
  try { const output = action(); db.exec('COMMIT'); return output; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function openLocal(directory: string, mode: 'init' | 'read' | 'sync') {
  secureDir(directory, mode === 'init');
  const file = join(directory, dbFile);
  if (!existsSync(file)) {
    if (mode !== 'init') return fail('not_initialized');
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const db = new DatabaseSync(file, { readOnly: mode === 'read' });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;');
    const version = () => db.prepare('PRAGMA user_version').get()?.user_version;
    if (mode === 'init' && version() === 0) tx(db, () => {
      if (version() !== 0) return;
      db.exec(`CREATE TABLE configuration (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), relay TEXT NOT NULL, label TEXT NOT NULL, sources TEXT NOT NULL,
        token TEXT NOT NULL, salt TEXT NOT NULL, installation_id TEXT NOT NULL, source_id TEXT, principal_id TEXT, workspace_id TEXT
      ) STRICT;
      CREATE TABLE progress (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), active_epoch INTEGER, staging_epoch INTEGER, rebuild_id TEXT NOT NULL,
        coverage_seq TEXT NOT NULL DEFAULT '0', coverage_start_utc TEXT, coverage_end_utc TEXT,
        pricing_version TEXT NOT NULL DEFAULT '', known_gap INTEGER NOT NULL DEFAULT 0, pending_sources TEXT
      ) STRICT;
      CREATE TABLE file_checkpoints (id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE event_checkpoints (id TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE duplicate_keys (id TEXT PRIMARY KEY) STRICT;
      CREATE TABLE outbox (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
      CREATE TABLE lease (singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT NOT NULL, deadline INTEGER NOT NULL) STRICT;
      PRAGMA user_version=2;`);
    });
    if (mode !== 'read' && version() === 1) tx(db, () => {
      if (version() !== 1) return;
      db.exec('ALTER TABLE progress ADD COLUMN pending_sources TEXT; PRAGMA user_version=2;');
    });
    if (version() !== 2 && !(mode === 'read' && version() === 1)) return fail('local_schema_version_mismatch');
    return db;
  } catch (error) { db.close(); throw error; }
}

export type Config = Connection & { label: string; sources: string; salt: string; source_id: string | null;
  principal_id: string | null; workspace_id: string | null };
export type Paired = Config & { source_id: string; principal_id: string; workspace_id: string };
export function config(db: DatabaseSync) { return db.prepare('SELECT * FROM configuration').get() as Config | undefined; }
export function paired(db: DatabaseSync): Paired {
  const row = config(db);
  if (!row?.source_id || !row.principal_id || !row.workspace_id) return fail('not_paired');
  return { ...row, source_id: row.source_id, principal_id: row.principal_id, workspace_id: row.workspace_id };
}

export type Progress = { active_epoch: number | null; staging_epoch: number | null; rebuild_id: string;
  coverage_seq: string; coverage_start_utc: string | null; coverage_end_utc: string | null; pricing_version: string; known_gap: number;
  pending_sources?: string | null };
export function progress(db: DatabaseSync) {
  return db.prepare('SELECT * FROM progress').get() as Progress | undefined ?? fail('missing_local_progress');
}
export const enabled = (row: Config) => JSON.parse(row.sources) as Source[];
export function scanSources(row: Config): Source[] {
  const sources = enabled(row);
  if (!sources.includes('cc-switch')) return sources;
  return [...sources.filter(source => source !== 'kimi-code' && source !== 'codex'), 'codex'];
}
export const queued = (db: DatabaseSync) => db.prepare('SELECT id,body FROM outbox ORDER BY rowid LIMIT 1').get() as
  { id: string; body: string } | undefined;
export const backlog = (db: DatabaseSync) => Number(db.prepare('SELECT count(*) AS n FROM outbox').get()?.n);

export async function lease<T>(db: DatabaseSync, action: (guard: () => void) => Promise<T>) {
  const owner = randomUUID(), ttl = 120_000;
  const now = Date.now();
  if (!db.prepare(`INSERT INTO lease VALUES (1,?,?) ON CONFLICT(singleton)
    DO UPDATE SET owner=excluded.owner,deadline=excluded.deadline WHERE lease.deadline<=?`).run(owner, now + ttl, now).changes)
    return fail('collector_busy');
  const guard = () => {
    if (!db.prepare('UPDATE lease SET deadline=? WHERE owner=?').run(Date.now() + ttl, owner).changes) fail('collector_lease_lost');
  };
  const heartbeat = setInterval(() => { try { guard(); } catch { /* The next fenced write will fail. */ } }, ttl / 4);
  heartbeat.unref();
  try { return await action(guard); }
  finally { clearInterval(heartbeat); db.prepare('DELETE FROM lease WHERE owner=?').run(owner); }
}
