import type { QuotaReading } from '@subpulse/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { UsageScenarioId } from './state';
import { useStore } from './store';
import { quotasFor } from './usageScenarios';

/*
 * Plan-limit readings as last fetched from the gateway. Between fetches they keep
 * their own read time and age honestly: a 5-hour reading not refreshed for half an
 * hour turns 未知 instead of looking current. A refresh can only bring what the
 * collectors have reported; a device that stopped reporting stays stale.
 * Each answer is also saved for the widget snapshots, so the widgets refresh with it.
 */

/** Where readings come from. Resolves with the gateway's latest readings, or rejects; `signal` cancels it. */
export type QuotaSource = (scenarioId: UsageScenarioId, nowMs: number, signal: AbortSignal) => Promise<QuotaReading[]>;

/** MOCK gateway: the demo scenario's readings, collected moments before the request. */
export const mockQuotaSource: QuotaSource = (scenarioId, nowMs, signal) =>
  new Promise((resolve, reject) => {
    const t = window.setTimeout(() => resolve(quotasFor(scenarioId, nowMs, 20_000)), 450);
    signal.addEventListener('abort', () => {
      window.clearTimeout(t);
      reject(signal.reason);
    });
  });

export interface QuotaFeed {
  /** Only readings the source returned for the current scenario: empty until the first answer. */
  readings: QuotaReading[];
  status: 'idle' | 'loading' | 'error';
  /** When the last refresh succeeded (null until one has). */
  checkedAtMs: number | null;
  /** Fetch now, cancelling a request in flight. */
  refresh: () => void;
}

const QuotaFeedContext = createContext<QuotaFeed | null>(null);

/** A return to the app refreshes, unless the last check was this recent. */
const RECHECK_ON_RETURN_MS = 60_000;

type FeedState = { scenarioId: UsageScenarioId; readings: QuotaReading[]; status: QuotaFeed['status']; checkedAtMs: number | null };

export function QuotaFeedProvider({ children, source = mockQuotaSource }: { children: ReactNode; source?: QuotaSource }) {
  const { ready, data, settings, updateData } = useStore();
  const scenarioId = data.usage.scenarioId;
  // Nothing is shown, notified or popped up before the source has answered: no readings made up on the client.
  const [state, setState] = useState<FeedState>(() => ({ scenarioId, readings: [], status: 'loading', checkedAtMs: null }));
  const scenarioRef = useRef(scenarioId);
  const inFlight = useRef<AbortController | null>(null);
  const checkedRef = useRef<number | null>(null);

  const refresh = useCallback(() => {
    inFlight.current?.abort();
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    const sid = scenarioRef.current;
    const requestedAtMs = Date.now();
    setState((s) => (s.scenarioId === sid ? { ...s, status: 'loading' } : { scenarioId: sid, readings: [], status: 'loading', checkedAtMs: null }));
    source(sid, requestedAtMs, ctrl.signal).then(
      (readings) => {
        if (ctrl.signal.aborted) return; // superseded by a newer request, a scenario switch or unmount
        inFlight.current = null;
        checkedRef.current = Date.now();
        setState({ scenarioId: sid, readings, status: 'idle', checkedAtMs: checkedRef.current });
        // Another tab may have saved a newer answer meanwhile (this runs again on a save conflict): keep the newer one.
        updateData((d) => {
          const had = d.quotaReadings;
          return had && had.scenarioId === sid && had.requestedAtMs > requestedAtMs ? d : { ...d, quotaReadings: { scenarioId: sid, readings, requestedAtMs } };
        });
      },
      () => {
        if (ctrl.signal.aborted) return;
        inFlight.current = null;
        // Keep the old readings: they carry their own read time and age into 未知 on their own.
        setState((s) => ({ ...s, status: 'error' }));
      },
    );
  }, [source, updateData]);

  /** Automatic triggers leave a request in flight alone. */
  const refreshIfIdle = useCallback(() => {
    if (!inFlight.current) refresh();
  }, [refresh]);

  // On open and on every scenario switch (which cancels the old scenario's request).
  useEffect(() => {
    scenarioRef.current = scenarioId;
    if (ready) refresh();
  }, [ready, scenarioId, refresh]);

  // On return to the app, and on the chosen interval while it is visible.
  useEffect(() => {
    if (!ready) return;
    const visible = () => document.visibilityState === 'visible';
    const onVisible = () => {
      if (visible() && (checkedRef.current === null || Date.now() - checkedRef.current > RECHECK_ON_RETURN_MS)) refreshIfIdle();
    };
    document.addEventListener('visibilitychange', onVisible);
    const every = settings.quotaAutoRefreshMin * 60_000;
    const timer = every > 0 ? window.setInterval(() => visible() && refreshIfIdle(), every) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [ready, settings.quotaAutoRefreshMin, refreshIfIdle]);

  useEffect(
    () => () => {
      inFlight.current?.abort();
      inFlight.current = null;
    },
    [],
  );

  // A scenario switch shows nothing of the old scenario while the new one loads.
  const current = state.scenarioId === scenarioId;
  const readings = current ? state.readings : EMPTY;
  const status = current ? state.status : 'loading';
  const checkedAtMs = current ? state.checkedAtMs : null;
  const value = useMemo<QuotaFeed>(() => ({ readings, status, checkedAtMs, refresh }), [readings, status, checkedAtMs, refresh]);
  return <QuotaFeedContext.Provider value={value}>{children}</QuotaFeedContext.Provider>;
}

const EMPTY: QuotaReading[] = [];

export function useQuotaFeed(): QuotaFeed {
  const ctx = useContext(QuotaFeedContext);
  if (!ctx) throw new Error('useQuotaFeed must be used inside <QuotaFeedProvider>');
  return ctx;
}
