import { constants, setPriority } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { sync } from './collector.ts';
import { isRefreshAuthError, refreshComplete, refreshWait } from './protocol.ts';
import type { RefreshReceipt } from './protocol.ts';
import { backlog, openLocal, paired } from './state.ts';
import { CollectorError, fail } from './usage.ts';

const maximumBackoffMs = 60_000;
const jumpThresholdMs = 2_000;
const nextBackoff = (ms: number) => Math.min(ms ? ms * 2 : 1_000, maximumBackoffMs);

export async function daemon(directory: string, home: string, intervalMs: number, signal: AbortSignal) {
  const local = (() => {
    using db = openLocal(directory, 'read');
    const { relay, token, installation_id } = paired(db);
    return { relay, token, installation_id };
  })();
  try { setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* Best effort. */ }

  const sample = () => ({ wall: Date.now(), mono: performance.now() });
  let previous = sample();
  let fallback = previous;
  let backoffMs = 0;
  let reconnectAt = 0;
  let periodicBackoffMs = 0;
  let retryPeriodicAt = 0;
  let receipt: { value: RefreshReceipt; expires: number; attempted: boolean; sent: boolean } | undefined;

  async function collect() {
    {
      using db = openLocal(directory, 'sync');
      if (!(await sync(db, directory, home)).caught_up) fail('snapshot_incomplete');
      if (backlog(db) !== 0) fail('outbox_pending');
    }
    fallback = sample();
    periodicBackoffMs = 0;
    retryPeriodicAt = 0;
  }

  function deferPeriodicRetry() {
    periodicBackoffMs = nextBackoff(periodicBackoffMs);
    retryPeriodicAt = performance.now() + periodicBackoffMs;
  }

  while (!signal.aborted) {
    const now = sample();
    const elapsed = Math.max(now.wall - fallback.wall, now.mono - fallback.mono);
    if (Math.abs((now.wall - previous.wall) - (now.mono - previous.mono)) >= jumpThresholdMs) {
      backoffMs = 0;
      reconnectAt = 0;
      periodicBackoffMs = 0;
      retryPeriodicAt = 0;
    }
    previous = now;
    const untilFallback = Math.max(intervalMs - elapsed, retryPeriodicAt - now.mono);
    try {
      if (receipt && !receipt.sent && now.mono >= reconnectAt) {
        if (!receipt.attempted || now.mono < receipt.expires) {
          receipt.attempted = true;
          await refreshComplete(local, receipt.value, signal);
          backoffMs = 0;
          reconnectAt = 0;
        }
        receipt.sent = true;
        continue;
      }
      if (untilFallback <= 0) {
        try { await collect(); }
        catch (error) {
          if (isRefreshAuthError(error)) throw error;
          deferPeriodicRetry();
        }
        continue;
      }
      if (now.mono < reconnectAt) {
        await delay(Math.min(reconnectAt - now.mono, untilFallback), undefined, { signal });
        continue;
      }
      const deadline = untilFallback < 35_000 ? AbortSignal.timeout(Math.ceil(untilFallback)) : undefined;
      let job: Awaited<ReturnType<typeof refreshWait>>;
      try {
        job = await refreshWait(local, deadline ? AbortSignal.any([deadline, signal]) : signal);
      } catch (error) {
        if (deadline?.aborted && !isRefreshAuthError(error)) continue;
        throw error;
      }
      backoffMs = 0;
      reconnectAt = 0;
      if (!job || signal.aborted) continue;
      if (receipt?.value.request_id === job.request_id) {
        receipt.sent = false;
        continue;
      }
      const started = sample();
      const expires = started.mono + job.remaining_ttl_ms;
      const value: RefreshReceipt = { request_id: job.request_id, status: 'completed' };
      let auth: CollectorError | undefined;
      try {
        await collect();
      } catch (error) {
        if (isRefreshAuthError(error)) auth = error;
        const finished = sample();
        if (!auth && Math.max(finished.wall - fallback.wall, finished.mono - fallback.mono) >= intervalMs &&
            finished.mono >= retryPeriodicAt) deferPeriodicRetry();
        value.status = 'failed';
        value.error_code = error instanceof CollectorError && error.message === 'collector_busy' ? 'collector_busy' : 'sync_failed';
      }
      receipt = { value, expires, attempted: false, sent: false };
      if (auth) {
        if (!signal.aborted) {
          try { await refreshComplete(local, value, signal); } catch { /* Stop after the auth failure. */ }
        }
        throw auth;
      }
    } catch (error) {
      if (signal.aborted) break;
      if (isRefreshAuthError(error)) throw error;
      backoffMs = nextBackoff(backoffMs);
      reconnectAt = performance.now() + backoffMs;
    }
  }
}
