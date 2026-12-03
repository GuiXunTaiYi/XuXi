import type { QuotaReading } from '@subpulse/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../../App';
import type { QuotaSource } from '../../lib/quotaFeed';
import { SAMPLE_IDS } from '../../lib/sample';
import { initialState } from '../../lib/store';
import { quotasFor } from '../../lib/usageScenarios';
import { mountStore, readStored, setLayout, sleep, writeStored } from '../../test/helpers';

const nav = (name: string) => within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: new RegExp(name) });
const editButtons = () => screen.getAllByRole('button', { name: /^编辑第 \d+ 个小组件：/ }).map((b) => b.getAttribute('aria-label')!.replace(/^编辑第 \d+ 个小组件：/, ''));
const dialog = (name: string) => within(screen.getByRole('dialog', { name }));

async function openLab(source?: QuotaSource, strict = false) {
  const user = userEvent.setup();
  const tab = await mountStore(<App />, source, { strict });
  await screen.findByText('未来 30 天预计扣款');
  await user.click(nav('设置'));
  await user.click(screen.getByRole('button', { name: /^桌面小组件/ }));
  return { user, tab };
}

describe('widget lab', () => {
  it('opens on a home screen of three widgets, laid out in their own sizes', async () => {
    await openLab();
    expect(editButtons()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4']);
    const cells = within(screen.getByRole('list', { name: '桌面小组件排列' })).getAllByRole('listitem');
    expect(cells.map((li) => li.style.gridColumn)).toEqual(['span 1', 'span 1', 'span 2']);
    expect(screen.getByText('3 / 8')).toBeTruthy();
  });

  it('each widget on the home screen tells a screen reader what it shows', async () => {
    await openLab();
    const countdown = screen.getByRole('button', { name: '编辑第 1 个小组件：倒计时 2×2' });
    expect(countdown.getAttribute('aria-describedby')).toBeTruthy();
    const said = document.getElementById(countdown.getAttribute('aria-describedby')!)!.textContent!;
    expect(said).toMatch(/^下一次续费 .+，(今天|明天|后天|\d+ 天后)，\d+月\d+日 .+；截至 /);
    // The picture itself says the same, for wherever it is not inside a button.
    expect(within(countdown).getByRole('img', { hidden: true }).getAttribute('aria-label')).toContain(said);
  });

  it('adds a widget that counts only the subscriptions picked for it', async () => {
    const { user, tab } = await openLab();
    await user.click(screen.getByRole('button', { name: '添加' }));
    const d = dialog('添加小组件');
    await user.click(within(d.getByRole('radiogroup', { name: '小组件样式' })).getByRole('radio', { name: '账本' }));
    await user.click(within(d.getByRole('radiogroup', { name: '小组件尺寸' })).getByRole('radio', { name: '2×4' }));
    await user.click(d.getByRole('switch', { name: '全部订阅' }));
    // Nothing picked yet: it cannot be added.
    expect(d.getByText('至少选一个订阅。')).toBeTruthy();
    expect((d.getByRole('button', { name: '添加' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(d.getByRole('checkbox', { name: /Claude Max/ }));
    await user.click(d.getByRole('checkbox', { name: /Cursor Pro/ }));
    await user.click(d.getByRole('button', { name: '添加' }));

    expect(editButtons()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4', '账本 2×4']);
    expect(screen.getByText('Claude Max、Cursor Pro')).toBeTruthy();
    const added = tab.get().settings.widgets.at(-1)!;
    expect(added).toMatchObject({ style: 'ledger', size: 'medium', subscriptionIds: [SAMPLE_IDS.claudeMax, SAMPLE_IDS.cursorPro] });
    // Its own snapshot: only those two in the 30-day composition.
    const own = tab.get().data.widgetSnapshots[added.id]!;
    expect(own.composition?.map((c) => c.name).sort()).toEqual(['Claude Max', 'Cursor Pro']);
    await waitFor(async () => expect((await readStored())?.settings.widgets).toHaveLength(4));
  });

  it('moves and deletes widgets, and remembers the order', async () => {
    const { user, tab } = await openLab();
    const rev = tab.get().data.widgetSnapshot!.snapshotRev;
    await user.click(screen.getByRole('button', { name: '下移第 1 个：倒计时 2×2' }));
    expect(editButtons()).toEqual(['额度 2×2', '倒计时 2×2', '时间轴 2×4']);
    // Moving a widget changes no snapshot input: the snapshot stays as it was.
    expect(tab.get().data.widgetSnapshot!.snapshotRev).toBe(rev);
    expect((screen.getByRole('button', { name: '上移第 1 个：额度 2×2' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '下移第 3 个：时间轴 2×4' }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: '编辑第 2 个小组件：倒计时 2×2' }));
    await user.click(dialog('编辑小组件').getByRole('button', { name: '删除' }));
    expect(editButtons()).toEqual(['额度 2×2', '时间轴 2×4']);
    // Focus lands on the row that took its place, not on the page.
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^时间轴 2×4/));
    await waitFor(async () => expect((await readStored())?.settings.widgets.map((w) => w.style)).toEqual(['quota', 'timeline']));
    expect(tab.get().settings.widgets).toHaveLength(2);
  });

  it('holds at most eight, also when another tab filled it while the sheet was open', async () => {
    const { user, tab } = await openLab();
    await user.click(screen.getByRole('button', { name: '添加' }));
    const w = tab.get().settings.widgets[0]!;
    act(() => tab.get().updateSettings({ widgets: Array.from({ length: 8 }, (_, i) => ({ ...w, id: `w${i}` })) }));
    await user.click(dialog('添加小组件').getByRole('button', { name: '添加' }));
    expect(screen.getByText('已经有 8 个小组件，删掉一个再添加')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '添加小组件' })).toBeTruthy(); // kept open, nothing dropped silently
    expect(tab.get().settings.widgets).toHaveLength(8);

    await user.click(dialog('添加小组件').getByRole('button', { name: '关闭' }));
    expect((screen.getByRole('button', { name: '添加' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/最多 8 个，删掉一个才能再添加/)).toBeTruthy();
  });

  it('keeps focus where it is in the editor while the app re-renders', async () => {
    const { user, tab } = await openLab();
    await user.click(screen.getByRole('button', { name: '添加' }));
    const d = dialog('添加小组件');
    await user.click(d.getByRole('switch', { name: '全部订阅' }));
    const box = d.getByRole('checkbox', { name: /Cursor Pro/ });
    box.focus();
    act(() => tab.get().updateSettings({ theme: 'dark' }));
    expect(document.activeElement).toBe(box);
    // The hint is a live region inside the dialog, tied to the choices.
    const hint = d.getByText('至少选一个订阅。');
    expect(hint.getAttribute('aria-live')).toBe('polite');
    expect(d.getByRole('group', { name: '只统计这些订阅' }).getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('a widget whose subscriptions were all deleted says so and shows nobody else’s numbers', async () => {
    const { tab } = await openLab();
    const mine = { id: 'mine', style: 'countdown' as const, size: 'small' as const, subscriptionIds: [SAMPLE_IDS.claudeMax] };
    act(() => tab.get().updateSettings({ widgets: [mine] }));
    act(() =>
      tab.get().updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((s) => (s.id === SAMPLE_IDS.claudeMax ? { ...s, deletedAtUtc: new Date().toISOString() } : s)) })),
    );
    expect(screen.getByText('所选订阅都已删除')).toBeTruthy();
    expect(tab.get().data.widgetSnapshots.mine!.upcomingCharges).toEqual([]);
  });

  it('plan limits on the widgets follow each refresh of the quota feed', async () => {
    const answers: Array<(r: QuotaReading[]) => void> = [];
    const source: QuotaSource = () => new Promise((resolve) => answers.push(resolve));
    const { user, tab } = await openLab(source);
    const quota = () => within(screen.getByRole('img', { name: /套餐额度（2×2 小组件预览）/ }));
    // Before the gateway's first answer there is nothing to show, not a made-up number.
    expect(quota().getByText('暂无额度数据')).toBeTruthy();

    const readings = quotasFor('normal', Date.now(), 20_000);
    const rev = tab.get().data.widgetSnapshot!.snapshotRev;
    await act(async () => answers[0]!(readings));
    expect(quota().getByText('18%')).toBeTruthy();
    expect(tab.get().data.widgetSnapshot!.snapshotRev).toBeGreaterThan(rev);

    // A manual refresh in the lab brings ChatGPT Plus down to 5 %.
    await user.click(screen.getByRole('button', { name: '刷新' }));
    expect(screen.getByRole('button', { name: /刷新中/ })).toBeTruthy();
    await act(async () => answers.at(-1)!(readings.map((r) => (r.subscriptionId === SAMPLE_IDS.chatgptPlus && r.window === 'weekly' ? { ...r, remainingFraction: 0.05 } : r))));
    expect(quota().getByText('5%')).toBeTruthy();
    expect(quota().queryByText('18%')).toBeNull();
  });

  it('quota widgets follow 显示样式 on the home screen and in the editor; 2×1 stays as it is', async () => {
    const { user, tab } = await openLab();
    const layoutIn = (el: HTMLElement) => el.querySelector('[data-quota-layout]')?.getAttribute('data-quota-layout') ?? null;
    const home = () => screen.getByRole('img', { name: /套餐额度（2×2 小组件预览）/ });
    await waitFor(() => expect(layoutIn(home())).toBe('bars')); // after the first quota answer

    setLayout(tab, 'widgets', 'cards');
    expect(layoutIn(home())).toBe('cards');
    expect(home().querySelectorAll('svg[data-ring]')).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: /^编辑第 2 个小组件：额度 2×2/ }));
    const sheet = () => screen.getByRole('dialog', { name: '编辑小组件' });
    expect(layoutIn(within(sheet()).getByRole('img', { name: /套餐额度（2×2/ }))).toBe('cards');
    await user.click(within(screen.getByRole('radiogroup', { name: '小组件尺寸' })).getByRole('radio', { name: '2×4' }));
    expect(within(sheet()).getByRole('img', { name: /套餐额度（2×4/ }).querySelectorAll('svg[data-ring]')).toHaveLength(4);
    await user.click(within(screen.getByRole('radiogroup', { name: '小组件尺寸' })).getByRole('radio', { name: '2×1' }));
    const compact = within(sheet()).getByRole('img', { name: /套餐额度（2×1/ });
    expect(layoutIn(compact)).toBeNull();
    expect(compact.querySelector('svg[data-ring]')).toBeNull();
  });

  it('an old save with one widget design opens with that design first', async () => {
    const saved = initialState(Date.now());
    const { widgets: _drop, ...legacy } = saved.settings;
    await writeStored({ ...saved, settings: { ...legacy, widgetStyle: 'calendar' } });
    const tab = await mountStore();
    expect(tab.get().settings.widgets.map((w) => w.style)).toEqual(['calendar', 'quota', 'timeline']);
    expect('widgetStyle' in tab.get().settings).toBe(false);
  });
});

describe('widget lab as the app really runs: StrictMode, and more than one tab', () => {
  const pendingSource = () => {
    const answers: Array<(r: QuotaReading[]) => void> = [];
    const source: QuotaSource = () => new Promise((resolve) => answers.push(resolve));
    return { answers, source };
  };

  it('under StrictMode, adds, edits and deletes exactly once and follows the quota feed', async () => {
    const { answers, source } = pendingSource();
    const { user, tab } = await openLab(source, true);
    const quota = () => within(screen.getByRole('img', { name: /套餐额度（2×2 小组件预览）/ }));
    expect(quota().getByText('暂无额度数据')).toBeTruthy();
    // Effects run twice in StrictMode: answering every request still lands one reading set.
    const readings = quotasFor('normal', Date.now(), 20_000);
    await act(async () => answers.forEach((a) => a(readings)));
    expect(quota().getByText('18%')).toBeTruthy();
    await waitFor(async () => expect((await readStored())?.data.quotaReadings?.readings).toHaveLength(readings.length));

    await user.click(screen.getByRole('button', { name: '添加' }));
    const d = dialog('添加小组件');
    await user.click(within(d.getByRole('radiogroup', { name: '小组件样式' })).getByRole('radio', { name: '账本' }));
    await user.click(d.getByRole('switch', { name: '全部订阅' }));
    const box = d.getByRole('checkbox', { name: /Claude Max/ });
    await user.click(box);
    // The sheet keeps focus where it is while the app re-renders around it.
    act(() => tab.get().updateSettings({ theme: 'dark' }));
    expect(document.activeElement).toBe(box);
    await user.click(d.getByRole('button', { name: '添加' }));

    expect(editButtons()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4', '账本 2×2']);
    const added = tab.get().settings.widgets.at(-1)!;
    expect(tab.get().data.widgetSnapshots[added.id]!.composition?.map((c) => c.name)).toEqual(['Claude Max']);
    await waitFor(async () => expect((await readStored())?.settings.widgets).toHaveLength(4));

    await user.click(screen.getByRole('button', { name: '编辑第 4 个小组件：账本 2×2' }));
    await user.click(dialog('编辑小组件').getByRole('button', { name: '删除' }));
    expect(editButtons()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4']);
    await waitFor(async () => expect((await readStored())?.settings.widgets).toHaveLength(3));
    expect(tab.get().data.widgetSnapshots[added.id]).toBeUndefined();
  });

  it('a widget added in one tab shows in the other with its own snapshot, and a delete there removes it here', async () => {
    // Tab A never hears from the gateway itself; tab B does.
    const { user, tab: a } = await openLab(() => new Promise(() => undefined), true);
    const b = await mountStore(undefined, pendingSource().source);
    const inA = within(a.container);

    await user.click(inA.getByRole('button', { name: '添加' }));
    const d = dialog('添加小组件');
    await user.click(d.getByRole('switch', { name: '全部订阅' }));
    await user.click(d.getByRole('checkbox', { name: /Cursor Pro/ }));
    await user.click(d.getByRole('button', { name: '添加' }));
    const added = a.get().settings.widgets.at(-1)!;

    await waitFor(() => expect(b.get().settings.widgets.map((w) => w.id)).toContain(added.id));
    // Tab B derives the same widget's own snapshot from the same subscriptions.
    await waitFor(() => expect(new Set(b.get().data.widgetSnapshots[added.id]?.upcomingCharges?.map((c) => c.name))).toEqual(new Set(['Cursor Pro'])));

    act(() => b.get().updateSettings({ widgets: b.get().settings.widgets.filter((w) => w.id !== added.id) }));
    await waitFor(() => expect(editButtons()).toEqual(['倒计时 2×2', '额度 2×2', '时间轴 2×4']));
    await sleep(50);
    expect((await readStored())?.settings.widgets).toHaveLength(3);
  });

  it('a quota answer saved by one tab reaches the widgets of another', async () => {
    const { tab: a } = await openLab(() => new Promise(() => undefined));
    const quota = () => within(within(a.container).getByRole('img', { name: /套餐额度（2×2 小组件预览）/ }));
    expect(quota().getByText('暂无额度数据')).toBeTruthy();

    const { answers, source } = pendingSource();
    await mountStore(undefined, source);
    await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    await act(async () => answers.forEach((r) => r(quotasFor('normal', Date.now(), 20_000))));
    await waitFor(() => expect(quota().getByText('18%')).toBeTruthy());
  });
});
