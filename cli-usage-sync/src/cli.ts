#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doctor, preview, setup, sync } from './collector.ts';
import { daemon } from './daemon.ts';
import { isRefreshAuthError } from './protocol.ts';
import { schedule } from './schedule.ts';
import { openLocal, stateDirectory } from './state.ts';
import { CollectorError, defaultSources, fail, isSource } from './usage.ts';

const help = `cli-usage-sync init --relay <origin> --pair-code <code> --device-label <name> [--sources claude-cage,codex,kimi-code]
cli-usage-sync scan --dry-run
cli-usage-sync sync --once
cli-usage-sync switch-sources --sources cc-switch,claude-cage
cli-usage-sync daemon [--interval-minutes <1..1440>] (default: 30)
cli-usage-sync doctor`;

function sourceArgs(value?: string) {
  const sources = value?.split(',') ?? [...defaultSources];
  if (!sources.every(isSource) || new Set(sources).size !== sources.length) return fail('invalid_command');
  return sources.sort();
}

function initArgs(args: string[]) {
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index], value = args[index + 1];
    if (!name || !value || value.startsWith('--') || !['--relay', '--pair-code', '--device-label', '--sources'].includes(name) ||
        options.has(name)) return fail('invalid_command');
    options.set(name, value);
  }
  const relay = options.get('--relay'), label = options.get('--device-label');
  if (!relay || !label) return fail('invalid_command');
  return { relay, label, sources: sourceArgs(options.get('--sources')), code: options.get('--pair-code') };
}

export async function runCli(args: string[], fixture?: { directory: string; home: string }) {
  const [command, sub] = args;
  if (!command || (args.length === 1 && (command === '--help' || command === '-h'))) return { help };
  const directory = () => fixture?.directory ?? stateDirectory(process.env);
  const home = () => fixture?.home ?? homedir();
  if (command === 'init') {
    const options = initArgs(args.slice(1));
    const state = directory();
    using db = openLocal(state, 'init');
    const result = await setup(db, { ...options, code: options.code ?? (fixture ? undefined : process.env.SUBPULSE_CLI_PAIR_CODE) });
    return { ...result, schedule: schedule(state) };
  }
  if (command === 'scan' && sub === '--dry-run' && args.length === 2) {
    const state = directory();
    using db = openLocal(state, 'read');
    return await preview(db, state, home());
  }
  if (command === 'sync' && sub === '--once' && args.length === 2) {
    const state = directory();
    using db = openLocal(state, 'sync');
    return await sync(db, state, home());
  }
  if (command === 'switch-sources' && sub === '--sources' && args.length === 3 && args[2]) {
    const sources = sourceArgs(args[2]);
    const state = directory();
    using db = openLocal(state, 'sync');
    return await sync(db, state, home(), sources);
  }
  if (command === 'daemon') {
    const minutes = args.length === 1 ? 30 : Number(args[2]);
    if (!(args.length === 1 || (args.length === 3 && sub === '--interval-minutes' && /^\d+$/.test(args[2]!))) ||
        !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) return fail('invalid_command');
    const shutdown = new AbortController();
    const stop = () => shutdown.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      await daemon(directory(), home(), minutes * 60_000, shutdown.signal);
      return { ok: true };
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
  if (command === 'doctor' && args.length === 1) {
    using db = openLocal(directory(), 'read');
    return await doctor(db, home());
  }
  return fail('invalid_command');
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runCli(process.argv.slice(2));
    if ('help' in result && result.help) process.stdout.write(`${result.help}\n`);
    else if ('schedule' in result && result.schedule) {
      const { schedule: commands, ...summary } = result;
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      for (const [name, command] of Object.entries(commands)) process.stdout.write(`\n[${name}]\n${command}\n`);
    } else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if ('ok' in result && result.ok === false) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`${error instanceof CollectorError ? error.message : 'cli_usage_sync_failed'}\n`);
    process.exitCode = process.argv[2] === 'daemon' && isRefreshAuthError(error) ? 0 : 1;
  }
}
