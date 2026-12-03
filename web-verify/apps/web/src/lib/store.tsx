import {
  localDateInZone,
  planReminders,
  reconcileReminders,
  rollForwardSubscription,
  type BackupBundle,
  type LocalDate,
} from '@subpulse/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { openRepository, storedRev, type Repository } from './repository';
import { createSampleData } from './sample';
import { defaultDisplayZone, QUOTA_REFRESH_MINUTES, sanitizeLayouts, type AppData, type LayoutSurface, type PersistedState, type QuotaLayout, type Settings, type TabKey } from './state';
import { deriveWidgetSnapshots, sanitizeWidgets, snapshotInputsKey } from './widgets';

/* ---------------- reducer ---------------- */

type Action =
  | { type: 'hydrate'; state: PersistedState; nowMs: number }
  | { type: 'mutate'; fn: (s: PersistedState) => PersistedState; nowMs: number };

interface StoreState {
  ready: boolean;
  persisted: PersistedState;
}

/**
 * Re-derive reminder schedule + widget snapshot from the source data.
 * Runs inside the reducer so every mutation yields a consistent state.
 */
function withDerived(s: PersistedState, nowMs: number): PersistedState {
  // Roll-forward is judged in each subscription's billingZone, never the display zone.
  const subscriptions = s.data.subscriptions.map((sub) => rollForwardSubscription(sub, s.data.terms, nowMs));
  const live = subscriptions.filter((x) => !x.deletedAtUtc);
  const desired = planReminders(live, { nowUtc: nowMs, displayZone: s.settings.displayZone });
  const reminders = reconcileReminders(s.data.reminders, desired, nowMs);
  const rolled = { ...s, data: { ...s.data, subscriptions, reminders } };
  return { ...rolled, data: { ...rolled.data, ...deriveWidgetSnapshots(rolled, nowMs) } };
}

function reducer(state: StoreState, action: Action): StoreState {
  switch (action.type) {
    case 'hydrate':
      return { ready: true, persisted: withDerived(action.state, action.nowMs) };
    case 'mutate': {
      const next = action.fn(state.persisted);
      const prev = state.persisted;
      // UI-only settings (theme, frame mode, widget order / design / size) don't touch billing data: skip re-deriving
      // so the widget snapshot revision only moves when its inputs change.
      const inputsSame =
        next !== prev &&
        next.data === prev.data &&
        next.settings.displayZone === prev.settings.displayZone &&
        next.settings.displayCurrency === prev.settings.displayCurrency &&
        snapshotInputsKey(next.settings.widgets) === snapshotInputsKey(prev.settings.widgets);
      return { ...state, persisted: inputsSame ? next : withDerived(next, action.nowMs) };
    }
  }
}

export function initialState(nowMs: number, settings?: Partial<Settings> & { widgetStyle?: unknown; quotaLayout?: unknown }): PersistedState {
  const displayZone = settings?.displayZone ?? defaultDisplayZone();
  const today = localDateInZone(nowMs, displayZone);
  const sample = createSampleData(today, new Date(nowMs).toISOString());
  return {
    version: 1,
    settings: {
      displayCurrency: settings?.displayCurrency ?? 'CNY',
      displayZone,
      theme: settings?.theme ?? 'system',
      frameMode: settings?.frameMode ?? 'phone',
      // Saves from before there could be several widgets carry one `widgetStyle`.
      widgets: sanitizeWidgets(settings?.widgets, settings?.widgetStyle),
      // Saves from before each page had its own layout carry one `quotaLayout` for all of them.
      layouts: sanitizeLayouts(settings?.layouts, settings?.quotaLayout),
      quotaFiveHour: settings?.quotaFiveHour !== false,
      quotaAutoRefreshMin: QUOTA_REFRESH_MINUTES.find((m) => m === settings?.quotaAutoRefreshMin) ?? 15,
    },
    data: {
      ...sample,
      dismissedCharges: [],
      reminders: [],
      widgetSnapshot: null,
      widgetSnapshots: {},
      quotaReadings: null,
      usage: { scenarioId: 'normal', assignments: {} },
    },
  };
}

/** Accept a stored state and fill fields added later; null when it is not ours. */
function normalizeLoaded(v: unknown, nowMs: number): PersistedState | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Partial<PersistedState> & { data?: Partial<AppData>; settings?: Partial<Settings> & { widgetStyle?: unknown; quotaLayout?: unknown } };
  if (s.version !== 1 || !s.settings || !s.data || !Array.isArray(s.data.subscriptions) || !Array.isArray(s.data.terms)) return null;
  // Fields added later may be absent (older saves), but a present field we cannot read means
  // the record is not ours to rewrite: treat it as unreadable instead of defaulting it away.
  for (const key of ['fxRates', 'payments', 'dismissedCharges', 'reminders'] as const) {
    if (s.data[key] !== undefined && !Array.isArray(s.data[key])) return null;
  }
  const isRecord = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x);
  if (s.data.widgetSnapshots !== undefined && !isRecord(s.data.widgetSnapshots)) return null;
  const fed = s.data.quotaReadings;
  if (fed !== undefined && fed !== null && !(isRecord(fed) && typeof fed.scenarioId === 'string' && Array.isArray(fed.readings) && (fed.requestedAtMs === undefined || typeof fed.requestedAtMs === 'number'))) return null;
  if (s.settings.widgets !== undefined && !Array.isArray(s.settings.widgets)) return null;
  const defaults = initialState(nowMs, s.settings);
  const usage = s.data.usage && typeof s.data.usage === 'object' ? s.data.usage : defaults.data.usage;
  const { widgetStyle: _legacy, quotaLayout: _legacyLayout, ...storedSettings } = s.settings;
  return {
    version: 1,
    rev: typeof s.rev === 'number' ? s.rev : 0,
    // The quota view prefs and widgets are already sanitized in the defaults; an odd stored value falls back.
    settings: {
      ...defaults.settings,
      ...storedSettings,
      widgets: defaults.settings.widgets,
      layouts: defaults.settings.layouts,
      quotaFiveHour: defaults.settings.quotaFiveHour,
      quotaAutoRefreshMin: defaults.settings.quotaAutoRefreshMin,
    },
    data: {
      subscriptions: s.data.subscriptions,
      terms: s.data.terms,
      fxRates: Array.isArray(s.data.fxRates) ? s.data.fxRates : [],
      payments: Array.isArray(s.data.payments) ? s.data.payments : [],
      dismissedCharges: Array.isArray(s.data.dismissedCharges) ? s.data.dismissedCharges : [],
      reminders: Array.isArray(s.data.reminders) ? s.data.reminders : [],
      widgetSnapshot: s.data.widgetSnapshot ?? null,
      widgetSnapshots: s.data.widgetSnapshots ?? {},
      // Saves from before the request time was kept read as the oldest possible answer.
      quotaReadings: fed ? { ...fed, requestedAtMs: fed.requestedAtMs ?? 0 } : null,
      usage: { scenarioId: usage.scenarioId ?? 'normal', assignments: usage.assignments ?? {} },
    },
  };
}

/* ---------------- context ---------------- */

export interface Toast {
  id: number;
  message: string;
  tone: 'neutral' | 'positive' | 'danger';
}

interface StoreContextValue {
  ready: boolean;
  repoKind: Repository['kind'] | 'pending';
  settings: Settings;
  data: AppData;
  nowMs: number;
  today: LocalDate;
  tab: TabKey;
  setTab: (t: TabKey, anchor?: string) => void;
  pendingAnchor: string | null;
  clearAnchor: () => void;
  mutate: (fn: (s: PersistedState) => PersistedState) => void;
  updateData: (fn: (d: AppData) => AppData) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  importBundle: (bundle: BackupBundle) => void;
  resetToSample: () => void;
  clearAll: () => void;
  toast: (message: string, tone?: Toast['tone']) => void;
  toasts: Toast[];
  /** Set when stored data could not be read: the app runs on sample data and never saves over it. */
  storageIssue: string | null;
}

const StoreContext = createContext<StoreContextValue | null>(null);

const THEME_KEY = 'subpulse.theme';

export function StoreProvider({ children }: { children: ReactNode }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [state, dispatch] = useReducer(reducer, undefined, () => ({ ready: false, persisted: initialState(Date.now()) }));
  const repoRef = useRef<Repository | null>(null);
  const [repoKind, setRepoKind] = useState<StoreContextValue['repoKind']>('pending');
  const [tab, setTabState] = useState<TabKey>('today');
  const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [storageIssue, setStorageIssue] = useState<string | null>(null);
  const persistBlocked = useRef(false);

  /*
   * Persistence model:
   * - every user mutation is recorded in `pending` until it has been saved;
   * - saves are revision-checked (`saveIfRev`); if another tab saved first we load its
   *   state, replay our pending mutations on top (they are pure functions) and retry;
   * - after a save we broadcast the new rev so other tabs pull it in.
   * Re-derivations (roll-forward, snapshots) are not mutations and never trigger a save,
   * which keeps two tabs from ping-ponging writes.
   */
  const baseRev = useRef(0);
  const pending = useRef<Array<(s: PersistedState) => PersistedState>>([]);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const channel = useRef<BroadcastChannel | null>(null);
  const allowOverwriteUnreadable = useRef(false);
  const latest = useRef(state.persisted);
  latest.current = state.persisted;

  const blockPersistence = useCallback((message: string) => {
    persistBlocked.current = true;
    setStorageIssue(message);
  }, []);

  const persist = useCallback((): Promise<void> => {
    saving.current = saving.current.then(async () => {
      const repo = repoRef.current;
      if (!repo || persistBlocked.current || pending.current.length === 0) return;
      const n = pending.current.length;
      const next: PersistedState = { ...latest.current, rev: baseRev.current + 1 };
      try {
        const r = await repo.saveIfRev(next, baseRev.current);
        if (r.ok) {
          baseRev.current = next.rev ?? 0;
          pending.current.splice(0, n);
          // A restore was allowed to replace unreadable data once; that permission ends with this save.
          allowOverwriteUnreadable.current = false;
          channel.current?.postMessage({ type: 'saved', rev: baseRev.current });
          return;
        }
        const remote = normalizeLoaded(r.current, Date.now());
        if (!remote) {
          if (allowOverwriteUnreadable.current) {
            // The user explicitly restored a backup over unreadable data.
            baseRev.current = storedRev(r.current);
            void persist();
          } else {
            blockPersistence('本地数据被其他窗口写成了无法识别的格式，已停止保存。');
          }
          return;
        }
        // Another tab saved first: rebase our unsaved edits onto its state; the
        // resulting state change schedules the retry.
        baseRev.current = remote.rev ?? 0;
        const rebased = pending.current.reduce((acc, fn) => fn(acc), remote);
        dispatch({ type: 'hydrate', state: rebased, nowMs: Date.now() });
      } catch {
        setToasts((t) => [...t, { id: Date.now(), message: '本地保存失败，请导出备份', tone: 'danger' }]);
      }
    });
    return saving.current;
  }, [blockPersistence]);

  /** Pull a newer state written by another tab (only when we have nothing unsaved). */
  const pullRemote = useCallback(() => {
    saving.current = saving.current.then(async () => {
      const repo = repoRef.current;
      if (!repo || persistBlocked.current) return;
      if (pending.current.length > 0) {
        void persist();
        return;
      }
      try {
        const remote = normalizeLoaded(await repo.load(), Date.now());
        if (!remote || (remote.rev ?? 0) === baseRev.current) return;
        baseRev.current = remote.rev ?? 0;
        // The user may have edited while the read was in flight: replay those edits on top
        // (the pending queue then saves them against the new base revision).
        const rebased = pending.current.reduce((acc, fn) => fn(acc), remote);
        dispatch({ type: 'hydrate', state: rebased, nowMs: Date.now() });
      } catch {
        /* next save will surface persistent errors */
      }
    });
  }, [persist]);

  // Load once.
  useEffect(() => {
    let alive = true;
    (async () => {
      const { repo, issue: openIssue } = await openRepository();
      repoRef.current = repo;
      let loaded: PersistedState | null = null;
      let issue: string | null = null;
      try {
        const raw = await repo.load();
        if (raw !== null) {
          loaded = normalizeLoaded(raw, Date.now());
          if (!loaded) issue = '本地数据格式无法识别，当前为临时示例数据，修改不会保存。可在设置中从备份恢复。';
          baseRev.current = storedRev(raw);
        }
      } catch {
        issue = '读取本地数据失败，当前为临时示例数据，修改不会保存。可在设置中从备份恢复。';
      }
      if (!alive) return;
      setRepoKind(repo.kind);
      // Never overwrite data we failed to read or could not reach.
      if (openIssue ?? issue) blockPersistence((openIssue ?? issue)!);
      dispatch({ type: 'hydrate', state: loaded ?? initialState(Date.now()), nowMs: Date.now() });
    })();
    return () => {
      alive = false;
    };
  }, [blockPersistence]);

  // Debounced save after user mutations.
  useEffect(() => {
    if (!state.ready || pending.current.length === 0) return;
    const handle = window.setTimeout(() => void persist(), 200);
    return () => window.clearTimeout(handle);
  }, [state.ready, state.persisted, persist]);

  // Flush on hide/close; re-sync when coming back; listen to other tabs.
  useEffect(() => {
    const onVisibility = () => (document.visibilityState === 'hidden' ? void persist() : pullRemote());
    const onPageHide = () => void persist();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('subpulse-state');
      ch.onmessage = (e: MessageEvent<{ type?: string; rev?: number }>) => {
        if (e.data?.type === 'saved' && e.data.rev !== baseRev.current) pullRemote();
      };
      channel.current = ch;
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      channel.current?.close();
      channel.current = null;
    };
  }, [persist, pullRemote]);

  // Clock: minute resolution is enough for "today" and staleness.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    const onVisible = () => document.visibilityState === 'visible' && setNowMs(Date.now());
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const settings = state.persisted.settings;
  const today = localDateInZone(nowMs, settings.displayZone);

  // Re-derive every 15 minutes of wall time (and on display-day change): billing zones
  // with :30 / :45 offsets roll over at different instants than the display zone.
  const bucket = `${today}|${Math.floor(nowMs / 900_000)}`;
  const lastBucket = useRef(bucket);
  useEffect(() => {
    if (!state.ready || lastBucket.current === bucket) return;
    lastBucket.current = bucket;
    dispatch({ type: 'mutate', fn: (s) => s, nowMs: Date.now() });
  }, [bucket, state.ready]);

  // Theme.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq.matches);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    };
    apply();
    try {
      localStorage.setItem(THEME_KEY, settings.theme);
    } catch {
      /* storage blocked */
    }
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme]);

  const toast = useCallback((message: string, tone: Toast['tone'] = 'neutral') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, message, tone }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2600);
  }, []);

  const mutate = useCallback((fn: (s: PersistedState) => PersistedState) => {
    pending.current.push(fn);
    dispatch({ type: 'mutate', fn, nowMs: Date.now() });
  }, []);
  const updateData = useCallback((fn: (d: AppData) => AppData) => mutate((s) => ({ ...s, data: fn(s.data) })), [mutate]);
  const updateSettings = useCallback((patch: Partial<Settings>) => mutate((s) => ({ ...s, settings: { ...s.settings, ...patch } })), [mutate]);

  const importBundle = useCallback(
    (b: BackupBundle) => {
      // An explicit, validated restore is allowed to replace unreadable stored data.
      persistBlocked.current = false;
      allowOverwriteUnreadable.current = true;
      setStorageIssue(null);
      mutate((s) => ({
        ...s,
        settings: { ...s.settings, displayCurrency: b.displayCurrency, displayZone: b.displayZone },
        data: {
          ...s.data,
          subscriptions: b.subscriptions,
          terms: b.terms,
          fxRates: b.fxRates,
          payments: b.payments ?? [],
          dismissedCharges: [],
          reminders: [],
        },
      }));
    },
    [mutate],
  );

  const resetToSample = useCallback(
    () =>
      mutate((s) => {
        const fresh = initialState(Date.now(), s.settings);
        return { ...fresh, data: { ...fresh.data, reminders: s.data.reminders, widgetSnapshot: s.data.widgetSnapshot, widgetSnapshots: s.data.widgetSnapshots, quotaReadings: s.data.quotaReadings } };
      }),
    [mutate],
  );

  const clearAll = useCallback(
    () =>
      mutate((s) => ({
        ...s,
        data: {
          ...s.data,
          subscriptions: [],
          terms: [],
          fxRates: [],
          payments: [],
          dismissedCharges: [],
          usage: { scenarioId: 'normal', assignments: {} },
        },
      })),
    [mutate],
  );

  const setTab = useCallback((t: TabKey, anchor?: string) => {
    setTabState(t);
    setPendingAnchor(anchor ?? null);
  }, []);

  const value = useMemo<StoreContextValue>(
    () => ({
      ready: state.ready,
      repoKind,
      settings,
      data: state.persisted.data,
      nowMs,
      today,
      tab,
      setTab,
      pendingAnchor,
      clearAnchor: () => setPendingAnchor(null),
      mutate,
      updateData,
      updateSettings,
      importBundle,
      resetToSample,
      clearAll,
      toast,
      toasts,
      storageIssue,
    }),
    [state.ready, state.persisted.data, repoKind, settings, nowMs, today, tab, setTab, pendingAnchor, mutate, updateData, updateSettings, importBundle, resetToSample, clearAll, toast, toasts, storageIssue],
  );

  // Read-only debug handle in development builds only — never shipped to production.
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __subpulse?: unknown }).__subpulse = { state: state.persisted };
  }, [state.persisted]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>');
  return ctx;
}

/** Bars or cards on one page (设置 → 显示样式). */
export const useLayout = (surface: LayoutSurface): QuotaLayout => useStore().settings.layouts[surface];
