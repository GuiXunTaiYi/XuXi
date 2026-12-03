import { describe, expect, it } from 'vitest';
import { readStored, writeStored } from '../test/helpers';
import { openRepository } from './repository';
import type { PersistedState } from './state';

const state = (rev: number, marker = 'x') => ({ version: 1, rev, marker }) as unknown as PersistedState;
const LS_KEY = 'subpulse.state-v1';

describe('repository', () => {
  it('IndexedDB: saveIfRev only lands when the stored rev matches', async () => {
    const { repo, issue } = await openRepository();
    expect(repo.kind).toBe('indexeddb');
    expect(issue).toBeNull();
    expect(await repo.saveIfRev(state(1), 0)).toEqual({ ok: true });
    expect(await repo.saveIfRev(state(2, 'a'), 1)).toEqual({ ok: true });
    // A writer still based on rev 1 must be refused and handed the newer state.
    const r = await repo.saveIfRev(state(2, 'b'), 1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.current).toMatchObject({ rev: 2, marker: 'a' });
    expect(await repo.load()).toMatchObject({ rev: 2, marker: 'a' });
  });

  it('falls back to localStorage only when IndexedDB does not exist, with the same semantics', async () => {
    const idb = globalThis.indexedDB;
    // @ts-expect-error simulate a runtime without IndexedDB
    delete globalThis.indexedDB;
    try {
      const { repo } = await openRepository();
      expect(repo.kind).toBe('localstorage');
      expect(await repo.saveIfRev(state(1), 0)).toEqual({ ok: true });
      expect((await repo.saveIfRev(state(1, 'stale'), 0)).ok).toBe(false);
      expect(JSON.parse(localStorage.getItem(LS_KEY)!)).toMatchObject({ rev: 1, marker: 'x' });
    } finally {
      globalThis.indexedDB = idb;
    }
  });

  it('migrates a copy left by an earlier localStorage fallback into an empty IndexedDB', async () => {
    localStorage.setItem(LS_KEY, JSON.stringify(state(4, 'from-ls')));
    const { repo } = await openRepository();
    expect(repo.kind).toBe('indexeddb');
    expect(await readStored()).toMatchObject({ rev: 4, marker: 'from-ls' });
    expect(localStorage.getItem(LS_KEY)).toBeNull();
  });

  it('does not migrate over existing IndexedDB data', async () => {
    await writeStored(state(7, 'idb'));
    localStorage.setItem(LS_KEY, JSON.stringify(state(1, 'old-ls')));
    await openRepository();
    expect(await readStored()).toMatchObject({ rev: 7, marker: 'idb' });
  });

  it('a failing IndexedDB never silently forks data into localStorage', async () => {
    const idb = globalThis.indexedDB;
    globalThis.indexedDB = {
      open() {
        throw new Error('transient failure');
      },
    } as unknown as IDBFactory;
    try {
      const { repo, issue } = await openRepository();
      expect(repo.kind).toBe('memory');
      expect(issue).toContain('IndexedDB');
      expect(localStorage.getItem(LS_KEY)).toBeNull();
    } finally {
      globalThis.indexedDB = idb;
    }
  });

  it('uses an existing localStorage copy when IndexedDB keeps failing', async () => {
    localStorage.setItem(LS_KEY, JSON.stringify(state(3, 'ls')));
    const idb = globalThis.indexedDB;
    globalThis.indexedDB = {
      open() {
        throw new Error('blocked');
      },
    } as unknown as IDBFactory;
    try {
      const { repo, issue } = await openRepository();
      expect(repo.kind).toBe('localstorage');
      expect(issue).toBeNull();
      expect(await repo.load()).toMatchObject({ rev: 3, marker: 'ls' });
    } finally {
      globalThis.indexedDB = idb;
    }
  });
});
