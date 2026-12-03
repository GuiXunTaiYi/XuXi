import type { QuotaReading } from '@subpulse/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { SAMPLE_IDS } from '../../lib/sample';
import { initialState } from '../../lib/store';
import { buildScenario } from '../../lib/usageScenarios';
import { mountStore, readStored, setLayout, writeStored } from '../../test/helpers';
import { QuotaView } from './QuotaView';

// The test setup fixes the clock per test, so the readings are built per test too.
let now: number;
let quotas: QuotaReading[];
beforeEach(() => {
  now = Date.now();
  quotas = buildScenario('normal', now).quotas;
});
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

/** Replace one plan's reading for a window. */
const withReading = (subscriptionId: string, window: QuotaReading['window'], over: Partial<QuotaReading>) =>
  quotas.map((q) => (q.subscriptionId === subscriptionId && q.window === window ? { ...q, ...over } : q));

const plans = () => within(screen.getByRole('list', { name: '各套餐额度' })).getAllByRole('listitem');
const planNames = () => plans().map((li) => li.querySelector('p')!.textContent);
const fiveHourBar = (name = 'Claude Max') => screen.getByRole('progressbar', { name: `${name} 5 小时窗口剩余` });

describe('plan limits view', () => {
  it('shows the 5-hour window by default and hides it on request', async () => {
    const user = userEvent.setup();
    const tab = await mountStore(<QuotaView quotas={quotas} />);
    expect(screen.getByText(/5 小时窗口 剩 90%/)).toBeTruthy();
    const sw = screen.getByRole('switch', { name: '5 小时窗口' });
    expect(sw.getAttribute('aria-checked')).toBe('true');

    await user.click(sw);
    expect(screen.queryByText(/5 小时窗口 剩/)).toBeNull();
    // Claude Max keeps its weekly limit.
    expect(screen.getByRole('progressbar', { name: 'Claude Max 本周剩余' }).getAttribute('aria-valuenow')).toBe('64');
    expect(tab.get().settings.quotaFiveHour).toBe(false);
  });

  it('draws the 5-hour window as a thin grey bar that turns orange when it will run out', async () => {
    const { unmount } = await mountStore(<QuotaView quotas={quotas} />);
    expect(fiveHourBar().getAttribute('aria-valuenow')).toBe('90');
    expect(fiveHourBar().className).toContain('h-[3px]');
    expect(fiveHourBar().firstElementChild?.className).toContain('bg-fg-3');
    unmount();
    // 80 % gone two hours into five: at this pace it runs out before the reset.
    await mountStore(<QuotaView quotas={withReading(SAMPLE_IDS.claudeMax, 'five_hour', { remainingFraction: 0.2 })} />);
    expect(fiveHourBar().firstElementChild?.className).toContain('bg-warn');
    expect(screen.getByText('很快用完')).toBeTruthy();
  });

  it('has no layout switch of its own: bars or cards come from the 显示样式 setting', async () => {
    const tab = await mountStore(<QuotaView quotas={quotas} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: /额度显示/ })).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: '各套餐额度' })).toBeNull();

    setLayout(tab, 'usage', 'cards');
    expect(plans()).toHaveLength(5);
    expect(screen.queryByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' })).toBeNull();

    setLayout(tab, 'usage', 'bars');
    expect(screen.queryByRole('list', { name: '各套餐额度' })).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' })).toBeTruthy();
  });

  it('as ring cards: one per plan, kept in order when the 5-hour window is hidden', async () => {
    const user = userEvent.setup();
    const tab = await mountStore(<QuotaView quotas={quotas} />);
    setLayout(tab, 'usage', 'cards');

    expect(plans()).toHaveLength(5);
    const chatgpt = plans()[0]!;
    expect(within(chatgpt).getByRole('img', { name: 'ChatGPT Plus 本周剩余 18%' })).toBeTruthy();
    expect(within(chatgpt).getByText(/^预计.+用完$/)).toBeTruthy();
    expect(within(chatgpt).getByText(/重置$/)).toBeTruthy();

    // In a card the 5-hour status and its reset get a line of their own, with 重置 spelled out.
    const claude = plans().find((c) => c.textContent?.includes('Claude Max'))!;
    expect(within(claude).getByText('5 小时 · 剩 90%')).toBeTruthy();
    expect(within(claude).getByText(/^.+ 重置$/, { selector: '.num p' })).toBeTruthy();
    expect(within(claude).getByRole('progressbar', { name: 'Claude Max 5 小时窗口剩余' })).toBeTruthy();

    const order = planNames();
    await user.click(screen.getByRole('switch', { name: '5 小时窗口' }));
    expect(claude.textContent).not.toContain('5 小时');
    expect(planNames()).toEqual(order);
  });

  it('keeps a used-up 5-hour window visible even with the window hidden, in red', async () => {
    const user = userEvent.setup();
    await mountStore(<QuotaView quotas={withReading(SAMPLE_IDS.claudeMax, 'five_hour', { remainingFraction: 0 })} />);
    await user.click(screen.getByRole('switch', { name: '5 小时窗口' }));
    expect(fiveHourBar().className).toContain('bg-danger/30');
    expect(screen.getByText('已用完')).toBeTruthy();
  });

  it('a used-up weekly limit shows a red track, not an empty grey one', async () => {
    await mountStore(<QuotaView quotas={withReading(SAMPLE_IDS.chatgptPlus, 'weekly', { remainingFraction: 0 })} />);
    const bar = screen.getByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect(bar.className).toContain('bg-danger/30');
    expect(screen.getByText('已用完')).toBeTruthy();
  });

  it.each(['bars', 'cards'] as const)('never shows an old number for an unknown reading (%s)', async (layout) => {
    const stale = { windowStartUtc: iso(now - 3 * DAY), resetAtUtc: iso(now + 4 * DAY), observedAtUtc: iso(now - 2 * DAY), remainingFraction: 0.77 };
    const reset = { windowStartUtc: iso(now - 8 * DAY), resetAtUtc: iso(now - DAY), observedAtUtc: iso(now - 2 * DAY), remainingFraction: 0.66 };
    const invalid = { remainingFraction: 1.55 };
    let list = withReading(SAMPLE_IDS.chatgptPlus, 'weekly', stale);
    list = list.map((q) => (q.subscriptionId === SAMPLE_IDS.gemini ? { ...q, ...reset } : q.subscriptionId === SAMPLE_IDS.cursorPro ? { ...q, ...invalid } : q));
    const tab = await mountStore(<QuotaView quotas={list} />);
    setLayout(tab, 'usage', layout);

    await screen.findByText(/已过时，不显示旧数字/);
    expect(screen.getByText(/之后已重置，等新数据/)).toBeTruthy();
    expect(screen.getByText('读数不完整，暂不显示')).toBeTruthy();
    for (const old of ['77%', '66%', '155%']) expect(screen.queryByText(old)).toBeNull();
    if (layout === 'cards') {
      // No arc for an unknown share: a dashed empty track and a dash in the middle.
      const ring = screen.getByRole('img', { name: 'ChatGPT Plus 本周剩余 未知' });
      expect(ring.querySelector('svg')!.getAttribute('data-ring')).toBe('unknown');
      expect(ring.querySelectorAll('circle')).toHaveLength(1);
      expect(ring.textContent).toBe('—');
    }
    // Unknown readings sort last.
    if (layout === 'cards') expect(planNames().slice(-3).sort()).toEqual(['ChatGPT Plus', 'Cursor Pro', 'Gemini AI Pro']);
  });

  it('with the 5-hour window hidden, a plan that reports only that window moves into one empty state', async () => {
    const user = userEvent.setup();
    const only5h = quotas.filter((q) => q.subscriptionId === SAMPLE_IDS.claudeMax && q.window === 'five_hour');
    await mountStore(<QuotaView quotas={only5h} />);
    expect(screen.getByText('90%')).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: '5 小时窗口' }));
    expect(screen.getByText('只有 5 小时窗口的读数，打开「5 小时窗口」查看。')).toBeTruthy();
    expect(screen.queryByText('90%')).toBeNull();
    expect(screen.queryByText(/另有/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /个订阅/ }));
    expect(screen.getByText(/Claude Max/)).toBeTruthy();
  });

  it('with no readings at all: one empty state, no controls, no widget action', async () => {
    await mountStore(<QuotaView quotas={[]} />);
    expect(screen.getByText('正在获取额度…')).toBeTruthy();
    expect(await screen.findByText('还没有任何订阅的额度数据。')).toBeTruthy(); // once the gateway has answered
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /小组件预览/ })).toBeNull();
    expect(screen.queryByText(/最新读数/)).toBeNull();
  });

  it('has no 5-hour switch when no plan reports that window, and no controls row at all then', async () => {
    await mountStore(<QuotaView quotas={quotas.filter((q) => q.window !== 'five_hour')} />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' })).toBeTruthy();
  });

  it('a used-up plan as a ring card: a faint red track, no arc', async () => {
    const tab = await mountStore(<QuotaView quotas={withReading(SAMPLE_IDS.chatgptPlus, 'weekly', { remainingFraction: 0 })} />);
    setLayout(tab, 'usage', 'cards');
    const ring = screen.getByRole('img', { name: 'ChatGPT Plus 本周剩余 0%' });
    expect(ring.querySelector('svg')!.getAttribute('data-ring')).toBe('empty');
    expect(ring.querySelector('circle')!.getAttribute('class')).toContain('stroke-danger/30');
    expect(within(plans()[0]!).getByText('已用完')).toBeTruthy();
  });

  it('dates the section from the readings on screen only', async () => {
    const user = userEvent.setup();
    // The 5-hour reading is the newest (1 min ago); the others are 2 hours old.
    const list = quotas.map((q) => ({ ...q, observedAtUtc: iso(now - (q.window === 'five_hour' ? 60_000 : 2 * HOUR)) }));
    await mountStore(<QuotaView quotas={list} />);
    await screen.findByText(/^最新读数/); // after the feed's first refresh
    const meta = () => screen.getByText(/^最新读数/).textContent;
    const before = meta();
    await user.click(screen.getByRole('switch', { name: '5 小时窗口' }));
    expect(meta()).not.toBe(before);
  });

  it('adds a quota widget to the home screen when there is none, and opens the widgets', async () => {
    const user = userEvent.setup();
    const tab = await mountStore(<QuotaView quotas={quotas} />);
    // The default home screen already has one: just go and look.
    expect(screen.getByText('桌面小组件里已有「额度」')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /查看小组件/ }));
    expect(tab.get().settings.widgets).toHaveLength(3);
    expect(tab.get().tab).toBe('settings');
    expect(tab.get().pendingAnchor).toBe('widget-lab');

    act(() => tab.get().updateSettings({ widgets: tab.get().settings.widgets.filter((w) => w.style !== 'quota') }));
    await user.click(screen.getByRole('button', { name: /添加额度小组件/ }));
    expect(tab.get().settings.widgets.map((w) => [w.style, w.size, w.subscriptionIds])).toEqual([
      ['countdown', 'small', null],
      ['timeline', 'medium', null],
      ['quota', 'small', null],
    ]);
    expect(screen.getByRole('button', { name: /查看小组件/ })).toBeTruthy();
  });

  // Backups list their fields explicitly (SettingsTab exportBackup), so these device prefs never reach one.
  it('remembers both choices across a reload', async () => {
    const user = userEvent.setup();
    const first = await mountStore(<QuotaView quotas={quotas} />);
    setLayout(first, 'usage', 'cards'); // as 设置 → 显示样式 → 用量 does
    await user.click(screen.getByRole('switch', { name: '5 小时窗口' }));
    await waitFor(async () => expect((await readStored())?.settings).toMatchObject({ layouts: { usage: 'cards' }, quotaFiveHour: false }));
    first.unmount();

    const again = await mountStore(<QuotaView quotas={quotas} />);
    expect(again.get().settings).toMatchObject({ layouts: { usage: 'cards' }, quotaFiveHour: false });
    expect(screen.getByRole('list', { name: '各套餐额度' })).toBeTruthy();
  });

  it('a stored layout value it does not know falls back to bars', async () => {
    const saved = initialState(now);
    await writeStored({ ...saved, settings: { ...saved.settings, layouts: { ...saved.settings.layouts, usage: 'grid' }, quotaFiveHour: 'no', quotaAutoRefreshMin: 7 } });
    const tab = await mountStore();
    expect(tab.get().settings.layouts.usage).toBe('bars');
    expect(tab.get().settings.quotaFiveHour).toBe(true);
    expect(tab.get().settings.quotaAutoRefreshMin).toBe(15);
  });
});
