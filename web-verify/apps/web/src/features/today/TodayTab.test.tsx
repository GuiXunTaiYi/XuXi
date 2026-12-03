import type { QuotaReading } from '@subpulse/core';
import { act, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { QuotaSource } from '../../lib/quotaFeed';
import { SAMPLE_IDS } from '../../lib/sample';
import type { QuotaLayout } from '../../lib/state';
import { quotasFor } from '../../lib/usageScenarios';
import { mountStore, setLayout } from '../../test/helpers';
import { TodayTab } from './TodayTab';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

/** Today with the gateway answering `readings` (or never / failing), in one layout. */
async function mountToday(layout: QuotaLayout, source: QuotaSource) {
  const tab = await mountStore(<TodayTab />, source);
  setLayout(tab, 'today', layout);
  return { tab, card: () => within(screen.getByRole('region', { name: /套餐额度/ })) };
}
const answer = (readings: QuotaReading[]): QuotaSource => () => Promise.resolve(readings);
const rings = (card: ReturnType<typeof within>) => card.queryAllByRole('img', { name: /剩余/ });

describe('Today: plan limits follow the 显示样式 setting', () => {
  it('bars: the plan about to run out leads, with a compact bar in its colour', async () => {
    const { card } = await mountToday('bars', answer(quotasFor('normal', Date.now())));
    expect(await card().findByText('ChatGPT Plus')).toBeTruthy();
    const bar = card().getByRole('progressbar', { name: 'ChatGPT Plus 剩余额度' });
    expect(bar.getAttribute('aria-valuenow')).toBe('18');
    expect(bar.firstElementChild!.className).toContain('bg-warn');
    expect(card().getByText(/^照现在速度.+用完 · .+ 重置$/)).toBeTruthy();
    expect(rings(card())).toHaveLength(0);
  });

  it('cards: compact ring tiles, most urgent first, four at most, the rest counted', async () => {
    const { card } = await mountToday('cards', answer(quotasFor('normal', Date.now())));
    expect(await card().findByText('1 个套餐额度需要留意')).toBeTruthy();
    const shown = rings(card());
    expect(shown).toHaveLength(4);
    expect(shown[0]!.getAttribute('aria-label')).toBe('ChatGPT Plus 本周剩余 18%');
    expect(card().getByText(/^预计.+用完$/)).toBeTruthy();
    expect(card().getAllByText('够用')).toHaveLength(3);
    expect(card().getByText('另有 1 个套餐')).toBeTruthy();
    expect(card().queryByRole('progressbar')).toBeNull();
    // Still one way into the usage tab.
    expect(card().getAllByRole('button')).toHaveLength(1);
  });

  it.each(['bars', 'cards'] as const)('a used-up plan is red, never an empty grey mark (%s)', async (layout) => {
    const readings = quotasFor('normal', Date.now()).map((q) => (q.subscriptionId === SAMPLE_IDS.chatgptPlus && q.window === 'weekly' ? { ...q, remainingFraction: 0 } : q));
    const { card } = await mountToday(layout, answer(readings));
    await card().findByText(layout === 'bars' ? /^已用完 · / : '已用完');
    if (layout === 'bars') {
      expect(card().getByRole('progressbar', { name: 'ChatGPT Plus 剩余额度' }).className).toContain('bg-danger/30');
    } else {
      const ring = card().getByRole('img', { name: 'ChatGPT Plus 本周剩余 0%' });
      expect(ring.querySelector('svg')!.getAttribute('data-ring')).toBe('empty');
    }
  });

  it.each(['bars', 'cards'] as const)('all fine: says so, and points at the plan with least left (%s)', async (layout) => {
    const now = Date.now();
    const ok = quotasFor('normal', now).filter((q) => q.subscriptionId !== SAMPLE_IDS.chatgptPlus);
    const { card } = await mountToday(layout, answer(ok));
    expect(await card().findByText('4 个套餐额度都够用')).toBeTruthy();
    if (layout === 'bars') {
      expect(card().getByText(/^剩得最少：Cursor Pro 42%/)).toBeTruthy();
      expect(card().getByRole('progressbar', { name: 'Cursor Pro 剩余额度' }).getAttribute('aria-valuenow')).toBe('42');
    } else {
      expect(rings(card()).map((r: HTMLElement) => r.getAttribute('aria-label'))).toContain('Cursor Pro 本月剩余 42%');
      expect(card().getAllByText('够用')).toHaveLength(4);
    }
  });

  it.each(['bars', 'cards'] as const)('unknown readings: no old number, no misleading arc or bar (%s)', async (layout) => {
    const now = Date.now();
    // Every reading four days old: past the 5-hour, weekly and monthly staleness limits.
    const stale = quotasFor('normal', now).map((q) => ({ ...q, windowStartUtc: iso(now - 5 * DAY), resetAtUtc: iso(now + 4 * DAY), observedAtUtc: iso(now - 4 * DAY) }));
    const { card } = await mountToday(layout, answer(stale));
    expect(await card().findByText('额度读数暂时未知')).toBeTruthy();
    expect(card().queryByText(/\d+%/)).toBeNull();
    expect(card().queryByRole('progressbar')).toBeNull();
    expect(card().queryByText(/都够用/)).toBeNull();
    if (layout === 'cards') {
      const shown = rings(card());
      expect(shown.length).toBeGreaterThan(0);
      for (const r of shown) {
        expect(r.getAttribute('aria-label')).toMatch(/剩余 未知$/);
        expect(r.querySelector('svg')!.getAttribute('data-ring')).toBe('unknown');
      }
      expect(card().getAllByText('未知').length).toBe(shown.length);
    }
    expect(card().getByText(/个读数未知，不按满额或 0 计/)).toBeTruthy();
  });

  it.each(['bars', 'cards'] as const)('loading, failed and empty feeds say so in words only (%s)', async (layout) => {
    const never: QuotaSource = () => new Promise(() => undefined);
    const first = await mountToday(layout, never);
    expect(first.card().getByText('正在获取额度…')).toBeTruthy();
    expect(rings(first.card())).toHaveLength(0);
    first.tab.unmount();

    const failing = await mountToday(layout, () => Promise.reject(new Error('offline')));
    expect(await failing.card().findByText('暂时没能获取额度')).toBeTruthy();
    failing.tab.unmount();

    const empty = await mountToday(layout, answer([]));
    expect(await empty.card().findByText('还没有额度数据')).toBeTruthy();
    expect(empty.card().queryByRole('progressbar')).toBeNull();
    expect(rings(empty.card())).toHaveLength(0);
  });
});
