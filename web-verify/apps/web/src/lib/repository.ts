import type { PersistedState } from './state';

/**
 * Offline-first persistence. All reads/writes go through this Repository.
 *
 * Writes are revision-checked (`saveIfRev`): the stored state carries a `rev`, and
 * a save only lands when the stored rev still equals the rev the caller started
 * from. Otherwise the caller gets the newer stored state back and rebases onto it,
 * so two open tabs never silently overwrite each other.
 */
export type SaveResult = { ok: true } | { ok: false; current: unknown };

export interface Repository {
  readonly kind: 'indexeddb' | 'localstorage' | 'memory';
  load(): Promise<unknown>;
  /** Atomically: if stored rev === expectedRev, store `state` (whose rev is expectedRev + 1). */
  saveIfRev(state: PersistedState, expectedRev: number): Promise<SaveResult>;
  clear(): Promise<void>;
}

const DB_NAME = 'subpulse';
const STORE = 'kv';
const KEY = 'state-v1';
const LS_KEY = 'subpulse.state-v1';

export const storedRev = (v: unknown): number =>
  v && typeof v === 'object' && typeof (v as { rev?: unknown }).rev === 'number' ? (v as { rev: number }).rev : 0;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

class IndexedDbRepository implements Repository {
  readonly kind = 'indexeddb' as const;
  constructor(private readonly db: IDBDatabase) {}

  load(): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const t = this.db.transaction(STORE, 'readonly');
      const req = t.objectStore(STORE).get(KEY);
      t.oncomplete = () => resolve(req.result ?? null);
      t.onerror = () => reject(t.error ?? new Error('IndexedDB read failed'));
    });
  }

  saveIfRev(state: PersistedState, expectedRev: number): Promise<SaveResult> {
    // get + compare + put inside ONE readwrite transaction → atomic across tabs.
    return new Promise((resolve, reject) => {
      const t = this.db.transaction(STORE, 'readwrite');
      const store = t.objectStore(STORE);
      let result: SaveResult = { ok: true };
      const get = store.get(KEY);
      get.onsuccess = () => {
        const current = get.result ?? null;
        if (current !== null && storedRev(current) !== expectedRev) {
          result = { ok: false, current };
          return;
        }
        store.put(state, KEY);
      };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error ?? new Error('IndexedDB write failed'));
      t.onabort = () => reject(t.error ?? new Error('IndexedDB write aborted'));
    });
  }

  clear(): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = this.db.transaction(STORE, 'readwrite');
      t.objectStore(STORE).delete(KEY);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error ?? new Error('IndexedDB clear failed'));
    });
  }
}

class LocalStorageRepository implements Repository {
  readonly kind = 'localstorage' as const;
  async load() {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as unknown) : null;
  }
  async saveIfRev(state: PersistedState, expectedRev: number): Promise<SaveResult> {
    // localStorage is synchronous, so read-compare-write cannot interleave with another tab's write.
    const raw = localStorage.getItem(LS_KEY);
    const current = raw ? (JSON.parse(raw) as unknown) : null;
    if (current !== null && storedRev(current) !== expectedRev) return { ok: false, current };
    localStorage.setItem(LS_KEY, JSON.stringify(state));
    return { ok: true };
  }
  async clear() {
    localStorage.removeItem(LS_KEY);
  }
}

class MemoryRepository implements Repository {
  readonly kind = 'memory' as const;
  private state: PersistedState | null = null;
  async load() {
    return this.state;
  }
  async saveIfRev(state: PersistedState, expectedRev: number): Promise<SaveResult> {
    if (this.state && storedRev(this.state) !== expectedRev) return { ok: false, current: this.state };
    this.state = structuredClone(state);
    return { ok: true };
  }
  async clear() {
    this.state = null;
  }
}

function readLocalStorageCopy(): unknown {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface OpenResult {
  repo: Repository;
  /** Human-readable reason when the app must not persist (data could be hidden elsewhere). */
  issue: string | null;
}

/**
 * Prefer IndexedDB, retrying transient open failures. We only fall back to
 * localStorage when IndexedDB does not exist at all or when localStorage already
 * holds this app's data — never because of a one-off failure, which would make the
 * real data (still in IndexedDB) look lost and fork it into a second store.
 */
export async function openRepository(): Promise<OpenResult> {
  if (typeof indexedDB !== 'undefined') {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const repo = new IndexedDbRepository(await openDb());
        // One-time migration of a copy written by an earlier localStorage fallback.
        const lsCopy = readLocalStorageCopy();
        if (lsCopy !== null && (await repo.load()) === null) {
          const ok = await repo.saveIfRev(lsCopy as PersistedState, 0);
          if (ok.ok) localStorage.removeItem(LS_KEY);
        }
        return { repo, issue: null };
      } catch {
        await sleep(150 * (attempt + 1));
      }
    }
    if (readLocalStorageCopy() !== null) return { repo: new LocalStorageRepository(), issue: null };
    return { repo: new MemoryRepository(), issue: '无法打开本地数据库（IndexedDB），本次修改不会保存，请刷新页面重试' };
  }
  try {
    const probe = '__subpulse_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return { repo: new LocalStorageRepository(), issue: null };
  } catch {
    return { repo: new MemoryRepository(), issue: '浏览器禁用了本地存储，本次修改不会保存' };
  }
}
