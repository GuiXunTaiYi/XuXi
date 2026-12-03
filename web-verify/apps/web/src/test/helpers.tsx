import { act, render, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { StrictMode, type ReactNode } from 'react';
import type { LayoutSurface, PersistedState, QuotaLayout } from '../lib/state';
import { QuotaFeedProvider, type QuotaSource } from '../lib/quotaFeed';
import { StoreProvider, useStore } from '../lib/store';

type StoreApi = ReturnType<typeof useStore>;

/** Mount a StoreProvider ("a tab") and expose its live context; `strict` mounts it as main.tsx does. */
export async function mountStore(children?: ReactNode, source?: QuotaSource, { strict = false }: { strict?: boolean } = {}) {
  const ref: { current: StoreApi | null } = { current: null };
  function Probe() {
    ref.current = useStore();
    return null;
  }
  const tree = (
    <StoreProvider>
      <QuotaFeedProvider source={source}>
        <Probe />
        {children}
      </QuotaFeedProvider>
    </StoreProvider>
  );
  const utils = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  await waitFor(() => expect(ref.current?.ready).toBe(true));
  return { get: () => ref.current!, ...utils };
}

function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('subpulse', 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('kv')) open.result.createObjectStore('kv');
    };
    open.onsuccess = () => {
      const t = open.result.transaction('kv', mode);
      const req = fn(t.objectStore('kv'));
      t.oncomplete = () => {
        open.result.close();
        resolve(req ? req.result : undefined);
      };
      t.onerror = () => reject(t.error);
    };
    open.onerror = () => reject(open.error);
  });
}

/** One page's 显示样式, as 设置 → 显示样式 sets it. */
export function setLayout(tab: { get: () => StoreApi }, surface: LayoutSurface, layout: QuotaLayout) {
  act(() => tab.get().updateSettings({ layouts: { ...tab.get().settings.layouts, [surface]: layout } }));
}

export const readStored = () => withStore<PersistedState | undefined>('readonly', (s) => s.get('state-v1')) as Promise<PersistedState | undefined>;
export const writeStored = (value: unknown) => withStore('readwrite', (s) => s.put(value, 'state-v1'));

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
