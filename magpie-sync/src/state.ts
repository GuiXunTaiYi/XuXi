import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { invalid } from './protocol.ts';

export function home(env: NodeJS.ProcessEnv) {
  const parent = process.platform === 'win32' ? env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local') : env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  const directory = resolve(env.SUBPULSE_SYNC_HOME ?? join(parent, 'subpulse-magpie-sync'));
  const inspect = (path: string) => {
    for (let part = path;; part = dirname(part)) {
      if (existsSync(join(part, '.git'))) return invalid('state_directory_inside_repository');
      if (part === dirname(part)) return;
    }
  };
  inspect(directory);
  let parentPath = directory;
  while (!existsSync(parentPath) && parentPath !== dirname(parentPath)) parentPath = dirname(parentPath);
  inspect(realpathSync(parentPath));
  return directory;
}
export function secureDir(directory: string, create: boolean) {
  const fresh = !existsSync(directory);
  if (fresh && !create) return invalid('not_initialized');
  if (fresh) mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) return invalid('unsafe_state_directory');
  const file = join(directory, 'sync.sqlite');
  const files = [file, `${file}-wal`, `${file}-shm`, `${file}-journal`];
  if (files.some(path => existsSync(path) && !lstatSync(path).isFile())) return invalid('unsafe_state_file');
  if (process.platform === 'win32') {
    const script = `$ErrorActionPreference='Stop'
$dir=$env:SUBPULSE_PRIVATE_DIR
$own=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
if ($env:SUBPULSE_PRIVATE_FRESH -eq '1') {
  $acl=Get-Acl -LiteralPath $dir
  $acl.SetAccessRuleProtection($true,$false)
  foreach ($rule in @($acl.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]))) { $acl.RemoveAccessRuleSpecific($rule) }
  foreach ($identity in @($own,$system)) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  }
  Set-Acl -LiteralPath $dir -AclObject $acl
}
foreach($path in @($dir,(Join-Path $dir 'sync.sqlite'),(Join-Path $dir 'sync.sqlite-wal'),(Join-Path $dir 'sync.sqlite-shm'),(Join-Path $dir 'sync.sqlite-journal'))) {
  if (!(Test-Path -LiteralPath $path)) { continue }
  $acl=Get-Acl -LiteralPath $path
  if ($path -eq $dir -and !$acl.AreAccessRulesProtected) { exit 1 }
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $own) { exit 1 }
  foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference -ne $own -and $rule.IdentityReference -ne $system) { exit 1 }
  }
}`;
    try {
      execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { env: { ...process.env, SUBPULSE_PRIVATE_DIR: directory, SUBPULSE_PRIVATE_FRESH: fresh ? '1' : '0' }, windowsHide: true, stdio: 'ignore' });
    } catch { return invalid('unsafe_state_permissions'); }
  } else {
    for (const target of [directory, ...files]) {
      if (!existsSync(target)) continue;
      const stat = lstatSync(target);
      if (stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return invalid('unsafe_state_permissions');
    }
  }
}
export type Protect = (directory: string, create: boolean) => void;
export function tx<Result>(db: DatabaseSync, action: () => Result): Result {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function openLocal(directory: string, create = false, protect: Protect = secureDir) {
  protect(directory, create);
  const file = join(directory, 'sync.sqlite');
  if (!existsSync(file)) {
    if (!create) return invalid('not_initialized');
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  if (!lstatSync(file).isFile()) return invalid('unsafe_state_file');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
    tx(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 1) return;
      if (version !== 0 || !create) return invalid('local_schema_version_mismatch');
      db.exec(`CREATE TABLE configuration(
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), relay TEXT NOT NULL, magpie TEXT NOT NULL, label TEXT NOT NULL,
        token TEXT NOT NULL, salt TEXT NOT NULL, installation_id TEXT NOT NULL,
        source_id TEXT, principal_id TEXT, workspace_id TEXT
      ) STRICT;
      CREATE TABLE sync_state(
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), active_epoch INTEGER, staging_epoch INTEGER, rebuild_id TEXT,
        replace_staging INTEGER NOT NULL DEFAULT 0, cursor TEXT, page_no INTEGER NOT NULL DEFAULT 0,
        coverage_seq TEXT NOT NULL DEFAULT '0', coverage_start_utc TEXT, paused TEXT
      ) STRICT;
      CREATE TABLE outbox(
        batch_id TEXT PRIMARY KEY, source_epoch INTEGER NOT NULL, payload_hash TEXT NOT NULL,
        body TEXT NOT NULL, final INTEGER NOT NULL, cursor TEXT NOT NULL
      ) STRICT;
      CREATE TABLE account_map(raw_account TEXT PRIMARY KEY, account_ref TEXT NOT NULL UNIQUE, alias TEXT) STRICT;
      CREATE TABLE sync_lease(singleton INTEGER PRIMARY KEY CHECK(singleton=1), owner TEXT NOT NULL, deadline INTEGER NOT NULL) STRICT;
      PRAGMA user_version=1;`);
    });
    return db;
  } catch (error) { db.close(); throw error; }
}
export type Config = { relay: string; magpie: string; label: string; token: string; salt: string; installation_id: string;
  source_id: string | null; principal_id: string | null; workspace_id: string | null };
export function config(db: DatabaseSync) { return db.prepare('SELECT * FROM configuration').get() as Config | undefined; }
export function paired(db: DatabaseSync) {
  const data = config(db);
  if (!data?.source_id || !data.principal_id || !data.workspace_id) return invalid('not_paired');
  return { ...data, source_id: data.source_id, principal_id: data.principal_id, workspace_id: data.workspace_id };
}
export type State = { active_epoch: number | null; staging_epoch: number | null; rebuild_id: string | null; replace_staging: number;
  cursor: string | null; page_no: number; coverage_seq: string; coverage_start_utc: string | null; paused: string | null };
export function state(db: DatabaseSync) {
  const value = db.prepare('SELECT * FROM sync_state').get() as State | undefined;
  return value ?? invalid('state_missing');
}
export type Outbox = { batch_id: string; source_epoch: number; payload_hash: string; body: string; final: number; cursor: string };
export function outbox(db: DatabaseSync) { return db.prepare('SELECT * FROM outbox ORDER BY rowid LIMIT 1').get() as Outbox | undefined; }
export function account(db: DatabaseSync, name: string, alias?: string) {
  const row = db.prepare(`INSERT INTO account_map(raw_account,account_ref,alias) VALUES (?,?,?) ON CONFLICT(raw_account)
    DO UPDATE SET alias=coalesce(excluded.alias,account_map.alias) RETURNING account_ref,alias`).get(name, `acct_${randomUUID()}`, alias ?? null);
  return { account_ref: String(row?.account_ref), alias: row?.alias ?? null };
}
export async function lease<Result>(db: DatabaseSync, action: (guard: () => void) => Promise<Result>) {
  const owner = randomUUID();
  const acquired = db.prepare(`INSERT INTO sync_lease VALUES (1,?,?) ON CONFLICT(singleton)
    DO UPDATE SET owner=excluded.owner,deadline=excluded.deadline WHERE sync_lease.deadline<=?`).run(owner, Date.now() + 60_000, Date.now());
  if (!acquired.changes) return invalid('collector_busy');
  const guard = () => {
    if (!db.prepare('UPDATE sync_lease SET deadline=? WHERE owner=? AND deadline>?').run(Date.now() + 60_000, owner, Date.now()).changes)
      invalid('collector_lease_lost');
  };
  try { return await action(guard); }
  finally { db.prepare('DELETE FROM sync_lease WHERE owner=?').run(owner); }
}
