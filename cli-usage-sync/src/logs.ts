import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fail, sha256 } from './usage.ts';
import type { LogSource } from './usage.ts';

const denied = /auth\.json|config\.toml|credentials|token|\.env|\.p12|key/i;
const chunkSize = 64 * 1024;
const maxLine = 8 * 1024 * 1024;
export const maxSnapshot = 32 * 1024 * 1024;
export const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export function allowedLogPath(path: string, source: LogSource) {
  const components = path.split(/[\\/]+/);
  const filename = components.at(-1);
  return components.every((part, index) =>
    (source === 'claude-cage' && index === components.length - 1 && part === 'token-usage.json') || !denied.test(part)) &&
    (source === 'claude-cage' ? filename === 'token-usage.json' :
      source === 'kimi-code' ? filename === 'wire.jsonl' : filename?.endsWith('.jsonl') === true);
}

export function logRoot(home: string, source: LogSource) {
  switch (source) {
    case 'claude-cage': return resolve(home, '.claude-cage');
    case 'codex': return resolve(home, '.codex', 'sessions');
    case 'kimi-code': return resolve(home, '.kimi-code', 'sessions');
    case 'claude-code': return resolve(home, '.claude', 'projects');
  }
}

export const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const rootAllowed = (root: string) => !root.split(/[\\/]+/).some(part => denied.test(part));

async function physicalDirectory(path: string) {
  const parsed = parse(path);
  let current = parsed.root;
  for (const part of path.slice(parsed.root.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    const item = await lstat(current);
    if (!item.isDirectory() || item.isSymbolicLink()) fail('unsafe_log_path');
  }
  return realpath(path);
}

export async function sourceAvailable(root: string, source: LogSource) {
  try {
    if (!rootAllowed(root)) return false;
    await physicalDirectory(root);
    if (source !== 'claude-cage') return true;
    const info = await lstat(join(root, 'token-usage.json'));
    return info.isFile() && !info.isSymbolicLink() && info.nlink === 1;
  } catch { return false; }
}

export async function* discover(root: string, source: LogSource, gap: () => void): AsyncGenerator<string> {
  if (!await sourceAvailable(root, source)) { gap(); return; }
  if (source === 'claude-cage') { yield 'token-usage.json'; return; }

  const pending = [''];
  while (pending.length) {
    const prefix = pending.pop()!;
    try {
      const folder = join(root, prefix);
      await physicalDirectory(folder);
      const entries = await readdir(folder, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        if (denied.test(entry.name) || entry.isSymbolicLink()) { gap(); continue; }
        const name = [prefix, entry.name].filter(Boolean).join('/');
        if (entry.isDirectory()) pending.push(name);
        else if (entry.isFile() && allowedLogPath(name, source)) yield name;
      }
    } catch { gap(); }
  }
}

export async function openLog(root: string, relPath: string, source: LogSource) {
  const path = resolve(root, relPath);
  const inside = relative(root, path);
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || isAbsolute(relPath) ||
      !allowedLogPath(relPath, source) || !allowedLogPath(path, source)) return fail('unsafe_log_path');
  const physicalRoot = await physicalDirectory(root);
  const parent = await physicalDirectory(dirname(path));
  if (relative(join(physicalRoot, dirname(inside)), parent) !== '') return fail('unsafe_log_path');
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n) return fail('unsafe_log_path');
  const file = await open(path, readFlags);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.dev !== entry.dev || info.ino !== entry.ino ||
        relative(path, await realpath(path)) !== '' || info.size > BigInt(Number.MAX_SAFE_INTEGER)) return fail('unsafe_log_path');
    return { file, size: Number(info.size), identity: `${info.dev}:${info.ino}:${info.birthtimeNs}` };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function bytes(file: FileHandle, position: number, length: number) {
  const buffer = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) return fail('log_changed_during_read');
    offset += bytesRead;
  }
  return buffer;
}

export const fingerprint = async (file: FileHandle, offset: number) => {
  const length = Math.min(offset, 2048);
  return sha256(Buffer.concat([await bytes(file, 0, length), await bytes(file, offset - length, length)]));
};

export async function readSnapshot(file: FileHandle, size: number): Promise<unknown> {
  if (size > maxSnapshot) return fail('snapshot_too_large');
  return JSON.parse((await bytes(file, 0, size)).toString('utf8').replace(/^\uFEFF/, ''));
}

export async function* completeLines(file: FileHandle, start: number, end: number) {
  let offset = start, lineStart = start, lineSize = 0;
  let parts: Buffer[] = [];
  while (offset < end) {
    const chunk = await bytes(file, offset, Math.min(chunkSize, end - offset));
    let cursor = 0;
    while (cursor < chunk.length) {
      const newline = chunk.indexOf(0x0a, cursor);
      const limit = newline < 0 ? chunk.length : newline;
      lineSize += limit - cursor;
      if (lineSize <= maxLine) parts.push(chunk.subarray(cursor, limit));
      else parts = [];
      cursor = limit + Number(newline >= 0);
      if (newline < 0) break;
      const next = offset + cursor;
      const line = lineSize <= maxLine ? Buffer.concat(parts, lineSize).toString('utf8').replace(/^\uFEFF/, '') : null;
      yield { offset: lineStart, next, line };
      lineStart = next;
      lineSize = 0;
      parts = [];
    }
    offset += chunk.length;
  }
}
