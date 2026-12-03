#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invalid, string, SyncError } from './protocol.ts';
import { account, home, openLocal, paired } from './state.ts';
import type { Protect } from './state.ts';
import { doctor, setup, syncOnce } from './sync.ts';

function flags(args: string[], allowed: string[]) {
  const result = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index], value = args[index + 1];
    if (!name || !allowed.includes(name) || result.has(name) || value === undefined || value.startsWith('--')) return invalid('invalid_command');
    result.set(name, value);
  }
  return result;
}
const sh = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const ps = (value: string) => `'${value.replaceAll("'", "''")}'`;
export function schedule(directory: string) {
  const cli = fileURLToPath(import.meta.url), node = process.execPath;
  const systemd = (value: string) => JSON.stringify(value.replaceAll('%', '%%').replaceAll('$', '$$'));
  const windowsScript = `$env:SUBPULSE_SYNC_HOME=${ps(directory)}; & ${ps(node)} ${ps(cli)} sync --once; exit $LASTEXITCODE`;
  const winArgs = `-NoProfile -NonInteractive -EncodedCommand ${Buffer.from(windowsScript, 'utf16le').toString('base64')}`;
  return {
    windows_powershell: `$action=New-ScheduledTaskAction -Execute ${ps("powershell.exe")} -Argument ${ps(winArgs)}; ` +
      "$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5); " +
      "Register-ScheduledTask -TaskName 'SubPulse-Magpie' -Action $action -Trigger $trigger -Force",
    linux_systemd_service: `[Service]\nType=oneshot\nEnvironment=${systemd(`SUBPULSE_SYNC_HOME=${directory}`)}\nExecStart=${systemd(node)} ${systemd(cli)} sync --once`,
    linux_systemd_timer: '[Timer]\nOnBootSec=1min\nOnUnitInactiveSec=5min\n[Install]\nWantedBy=timers.target',
    linux_cron: `*/5 * * * * SUBPULSE_SYNC_HOME=${sh(directory)} ${sh(node)} ${sh(cli)} sync --once`,
  };
}
export async function runSync(args: string[], options: { env?: NodeJS.ProcessEnv; directory?: string; protect?: Protect } = {}) {
  const [command, sub, ...rest] = args;
  const env = options.env ?? process.env;
  const directory = options.directory ?? home(env);
  if (command === 'init') {
    const values = flags(args.slice(1), ['--relay','--magpie','--pair-code','--device-label']);
    const relay = values.get('--relay'), magpie = values.get('--magpie'), deviceLabel = values.get('--device-label');
    if (!relay || !magpie || !deviceLabel) return invalid('invalid_command');
    using db = openLocal(directory, true, options.protect);
    const result = await setup(db, { relay, magpie, deviceLabel, code: values.get('--pair-code') ?? env.SUBPULSE_PAIR_CODE });
    return { ...result, schedule: schedule(directory) };
  }
  using db = openLocal(directory, false, options.protect);
  if (command === 'accounts') {
    paired(db);
    if (sub === 'list' && !rest.length) return { accounts: db.prepare('SELECT * FROM account_map ORDER BY raw_account').all() };
    if (sub === 'map' && rest[0]) {
      const values = flags(rest.slice(1), ['--alias']);
      const alias = values.get('--alias');
      return account(db, string(rest[0], 512), alias === undefined ? undefined : string(alias, 80));
    }
  }
  if (command === 'sync' && sub === '--once' && (!rest.length || (rest.length === 1 && rest[0] === '--confirm-feed-reset')))
    return await syncOnce(db, rest.length > 0);
  if (command === 'doctor' && !sub) return await doctor(db);
  return invalid('invalid_command');
}
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runSync(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if ('ok' in result && !result.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof SyncError ? error.message : 'magpie_sync_failed'}\n`);
    process.exitCode = 1;
  }
}
