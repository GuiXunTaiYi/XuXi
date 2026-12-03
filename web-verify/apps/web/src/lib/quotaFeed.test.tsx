import { quotaPeriodKey, type QuotaReading } from '@subpulse/core';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuotaView } from '../features/usage/QuotaView';
import { mountStore, readStored, sleep } from '../test/helpers';
import { useQuotaFeed, type QuotaSource } from './quotaFeed';
import type { UsageScenarioId } from './state';
import { quotasFor } from './usageScenarios';

/** The quota section wired to the feed, as on the usage tab. */
function Wired() {
  return <QuotaView quotas={useQuotaFeed().readings} />;
}

interface Call {
  scenarioId: UsageScenarioId;
  signal: AbortSignal;
  /** Answer with these readings (default: the scenario as the mock gateway has it). */
  resolve: (readings?: QuotaReading[]) => void;
  reject: () => void;
}

/** A source whose every request waits until the test settles it. */
function manualSource() {
  const calls: Call[] = [];
  const source: QuotaSource = (scenarioId, nowMs, signal) =>
    new Promise((resolve, reject) =>
      calls.push({ scenarioId, signal, resolve: (r) => resolve(r ?? quotasFor(scenarioId, nowMs, 20_000)), reject: () => reject(new Error('offline')) }),
    );
  return { source, calls, last: () => calls[calls.length - 1]! };
}

const answer = (c: Call, readings?: QuotaReading[]) => act(async () => c.resolve(readings));
const fail = (c: Call) => act(async () => c.reject());
const refreshButton = () => screen.getByRole('button', { name: '刷新额度' }) as HTMLButtonElement;
const setVisibility = (v: DocumentVisibilityState) => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(v);
const returnToApp = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

describe('quota feed', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows nothing made up before the first answer, then the answer with its age', async () => {
    const m = manualSource();
    await mountStore(<Wired />, m.source);
    expect(m.calls).toHaveLength(1); // on open
    expect(screen.getByText('正在获取额度…')).toBeTruthy();
    expect(screen.getByText('刷新中…')).toBeTruthy();
    expect(refreshButton().disabled).toBe(true);
    expect(screen.queryByText('64%')).toBeNull();

    await answer(m.last());
    expect(screen.getByText('64%')).toBeTruthy();
    expect(screen.getByText('最新读数：刚刚')).toBeTruthy();
    expect(screen.getByText('额度已刷新')).toBeTruthy();
    expect(refreshButton().disabled).toBe(false);
  });

  it('a manual refresh keeps the readings on screen while it loads', async () => {
    const user = userEvent.setup();
    const m = manualSource();
    await mountStore(<Wired />, m.source);
    await answer(m.last());
    await user.click(refreshButton());
    expect(m.calls).toHaveLength(2);
    expect(screen.getByText('刷新中 · 最新读数：刚刚')).toBeTruthy();
    expect(screen.getByText('64%')).toBeTruthy();
    expect(m.calls[0]!.signal.aborted).toBe(false); // it had already answered
  });

  it('a failure keeps what was there and says so; a later success clears it', async () => {
    const user = userEvent.setup();
    const m = manualSource();
    await mountStore(<Wired />, m.source);
    await fail(m.last());
    expect(screen.getByText('没能获取额度，稍后会自动再试，也可以点右上角刷新。')).toBeTruthy();
    expect(screen.getByText('刷新失败', { selector: 'span' })).toBeTruthy();

    await user.click(refreshButton());
    await answer(m.last());
    expect(screen.getByText('最新读数：刚刚')).toBeTruthy();

    await user.click(refreshButton());
    await fail(m.last());
    expect(screen.getByText('刷新失败 · 最新读数：刚刚')).toBeTruthy();
    expect(screen.getByText('64%')).toBeTruthy();
  });

  it('returning to the app refreshes only when the last check is over a minute old, and never on top of one in flight', async () => {
    const m = manualSource();
    await mountStore(<Wired />, m.source);
    returnToApp();
    expect(m.calls).toHaveLength(1); // the first request is still in flight
    await answer(m.last());
    returnToApp();
    expect(m.calls).toHaveLength(1); // checked moments ago
    vi.setSystemTime(Date.now() + 2 * 60_000);
    returnToApp();
    expect(m.calls).toHaveLength(2);
    expect(m.calls[0]!.signal.aborted).toBe(false);
  });

  it('refreshes on the chosen interval, only while visible and idle', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const real = window.setInterval.bind(window);
    // Capture only the feed's minute-scale timers; waitFor and the store clock keep real ones.
    vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      if (ms < 5 * 60_000) return real(fn, ms);
      timers.push({ fn, ms });
      return real(() => undefined, 1e9);
    }) as typeof window.setInterval);
    const m = manualSource();
    const tab = await mountStore(<Wired />, m.source);
    await answer(m.last());
    const tick = () => act(() => timers.filter((t) => t.ms === 15 * 60_000).at(-1)!.fn());

    tick(); // default: every 15 minutes
    expect(m.calls).toHaveLength(2);
    tick(); // that one is still in flight
    expect(m.calls).toHaveLength(2);
    await answer(m.last());

    setVisibility('hidden');
    tick();
    expect(m.calls).toHaveLength(2);

    // 仅打开/切回时: no timer at all.
    const before = timers.length;
    act(() => tab.get().updateSettings({ quotaAutoRefreshMin: 0 }));
    expect(timers.slice(before).some((t) => t.ms === 0)).toBe(false);
    act(() => tab.get().updateSettings({ quotaAutoRefreshMin: 5 }));
    expect(timers.at(-1)!.ms).toBe(5 * 60_000);
  });

  it('a scenario switch cancels the old request, shows nothing of either scenario until its answer, and ignores a late one', async () => {
    const m = manualSource();
    const tab = await mountStore(<Wired />, m.source);
    act(() => tab.get().updateData((d) => ({ ...d, usage: { ...d.usage, scenarioId: 'stalled' } })));
    await waitFor(() => expect(m.last().scenarioId).toBe('stalled'));
    expect(m.calls[0]!.signal.aborted).toBe(true);
    await answer(m.calls[0]!); // too late: ignored
    expect(screen.getByText('正在获取额度…')).toBeTruthy();

    await answer(m.last());
    // The home desktop stopped reporting 9 days ago: ChatGPT's reading is unknown, not refreshed.
    expect(screen.getByText(/之后已重置，等新数据/)).toBeTruthy();
  });

  it('unmounting cancels a request in flight', async () => {
    const m = manualSource();
    const tab = await mountStore(<Wired />, m.source);
    tab.unmount();
    expect(m.last().signal.aborted).toBe(true);
  });
});

describe('quota answers across tabs', () => {
  it('an older request answering last does not replace a newer saved answer', async () => {
    const a = manualSource();
    const b = manualSource();
    const tabA = await mountStore(undefined, a.source);
    const t0 = Date.now();
    vi.setSystemTime(t0 + 60_000);
    const tabB = await mountStore(undefined, b.source);
    await answer(b.last());
    await waitFor(async () => expect((await readStored())?.data.quotaReadings?.requestedAtMs).toBe(t0 + 60_000));
    await answer(a.last(), quotasFor('normal', t0, 20_000).map((r) => ({ ...r, remainingFraction: 0.99 })));
    // Tab A's save conflicts, replays its answer onto B's state, and keeps B's newer one.
    await waitFor(async () => expect((await readStored())?.rev).toBeGreaterThanOrEqual(2));
    await sleep(300);
    const stored = await readStored();
    expect(stored?.data.quotaReadings?.requestedAtMs).toBe(t0 + 60_000);
    expect(stored?.data.quotaReadings?.readings.some((r) => r.remainingFraction === 0.99)).toBe(false);
    expect(tabA.get().data.quotaReadings?.requestedAtMs).toBe(t0 + 60_000);
    tabB.unmount();
  });
});

describe('mock gateway windows', () => {
  it('keep their reset across refreshes, so a reminder for a window is not sent again', () => {
    const t = Date.now();
    const keys = (ms: number) => quotasFor('normal', ms).filter((q) => q.window !== 'five_hour').map(quotaPeriodKey);
    expect(keys(t + 3 * 3_600_000)).toEqual(keys(t));
    expect(keys(t + 7 * 3_600_000)).toEqual(keys(t));
  });

  it('use up the share left over a window, never refill it mid-window', () => {
    const t = Date.now();
    const left = (ms: number) => quotasFor('normal', ms).map((q) => q.remainingFraction);
    const now = left(t);
    const later = left(t + 3_600_000);
    later.forEach((v, i) => expect(v).toBeLessThanOrEqual(now[i]!));
  });
});
