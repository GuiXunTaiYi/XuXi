import { parseBackup, seasonOf } from '@subpulse/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { SAMPLE_IDS } from './lib/sample';
import { mountStore, readStored } from './test/helpers';

const nav = (name: string) => within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: new RegExp(name) });

async function mountApp() {
  const tab = await mountStore(<App />);
  await screen.findByText('未来 30 天预计扣款');
  return tab;
}

describe('app flows', () => {
  let exported: Blob | null = null;
  beforeEach(() => {
    exported = null;
    // jsdom has no object URLs; capture the exported blob instead of downloading.
    URL.createObjectURL = vi.fn((b: Blob) => {
      exported = b;
      return 'blob:test';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('Today is honest about a missing FX rate and shows the three buckets', async () => {
    await mountApp();
    expect(screen.getByText(/缺少 EUR→CNY 汇率/)).toBeTruthy();
    for (const label of ['本周', '下周', '之后']) expect(screen.getByText(label)).toBeTruthy();
    // No "spent this month" claim anywhere without payment records.
    expect(screen.queryByText(/本月已花/)).toBeNull();
  });

  it('switches a decision from the queue and persists it', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    const card = screen.getByText('Cursor Pro', { selector: 'span' }).closest('article')!;
    await user.click(within(card).getByRole('radio', { name: '留用' }));
    expect(tab.get().data.subscriptions.find((s) => s.id === SAMPLE_IDS.cursorPro)?.decisionState).toBe('keep');
    await waitFor(async () => expect((await readStored())?.data.subscriptions.find((s) => s.id === SAMPLE_IDS.cursorPro)?.decisionState).toBe('keep'));
  });

  it('adds a subscription from a template', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    await user.click(nav('订阅'));
    await user.click(screen.getByRole('button', { name: '新增订阅' }));
    await user.click(screen.getByRole('button', { name: /^Claude Pro/ }));
    const dialog = screen.getByRole('dialog', { name: /新增 · Claude Pro/ });
    expect((within(dialog).getByLabelText('金额') as HTMLInputElement).value).toBe('20.00');
    await user.click(within(dialog).getByRole('button', { name: '添加订阅' }));
    await waitFor(() => expect(tab.get().data.subscriptions.some((s) => s.name === 'Claude Pro')).toBe(true));
    const added = tab.get().data.subscriptions.find((s) => s.name === 'Claude Pro')!;
    expect(tab.get().data.terms.find((t) => t.subscriptionId === added.id)).toMatchObject({ amountMinor: 2000, currency: 'USD', cycleUnit: 'month' });
  });

  it('rejects invalid amounts instead of saving them', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    const before = tab.get().data.subscriptions.length;
    await user.click(nav('订阅'));
    await user.click(screen.getByRole('button', { name: '新增订阅' }));
    await user.click(screen.getByRole('button', { name: /^Claude Pro/ }));
    const dialog = screen.getByRole('dialog');
    const amount = within(dialog).getByLabelText('金额');
    await user.clear(amount);
    await user.type(amount, '19.999');
    await user.click(within(dialog).getByRole('button', { name: '添加订阅' }));
    expect(within(dialog).getByText(/金额格式无效/)).toBeTruthy();
    expect(tab.get().data.subscriptions.length).toBe(before);
  });

  it('explains the anchor day and only asks for it on month-end dates', async () => {
    const user = userEvent.setup();
    await mountApp();
    await user.click(nav('订阅'));
    await user.click(screen.getByRole('button', { name: '新增订阅' }));
    await user.click(screen.getByRole('button', { name: /^自定义订阅/ }));
    const dialog = screen.getByRole('dialog');
    const date = within(dialog).getByLabelText('下次续费日');

    fireEvent.change(date, { target: { value: '2027-01-15' } });
    expect(within(dialog).getByText(/每月 15 日扣款/)).toBeTruthy();
    expect(within(dialog).queryByRole('radiogroup', { name: '锚定日' })).toBeNull();

    fireEvent.change(date, { target: { value: '2027-02-28' } });
    const anchors = within(dialog).getByRole('radiogroup', { name: '锚定日' });
    await user.click(within(anchors).getByRole('button', { name: '31 日' }));
    expect(within(dialog).getByText(/每月 31 日扣款/)).toBeTruthy();
    // Preview shows the clamp-and-return behaviour.
    expect(within(dialog).getByText(/之后：.*3月31日/)).toBeTruthy();
  });

  it('exports a credential-free backup and restores it', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    act(() =>
      tab.get().updateData((d) => ({
        ...d,
        subscriptions: d.subscriptions.map((s) => (s.id === SAMPLE_IDS.claudeMax ? { ...s, notes: 'token sk-ant-api03-abcdefghijklmnop1234' } : s)),
      })),
    );
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /导出 JSON 备份/ }));
    expect(exported).not.toBeNull();
    const text = await exported!.text();
    expect(text).not.toContain('sk-ant-api03');
    const parsed = parseBackup(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // Wipe, then restore from the exported file.
    act(() => tab.get().clearAll());
    expect(tab.get().data.subscriptions).toHaveLength(0);
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(input, new File([text], 'backup.json', { type: 'application/json' }));
    await user.click(await screen.findByRole('button', { name: '替换当前数据' }));
    await waitFor(() => expect(tab.get().data.subscriptions).toHaveLength(parsed.bundle.subscriptions.length));
    expect(tab.get().data.subscriptions.find((s) => s.id === SAMPLE_IDS.claudeMax)?.notes).toContain('[已移除疑似密钥]');
  });

  it('refuses a tampered backup without touching data', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    const before = tab.get().data.subscriptions.length;
    await user.click(nav('设置'));
    const input = document.querySelector('input[type=file]') as HTMLInputElement;
    const bad = JSON.stringify({ schemaVersion: 1, exportedAtUtc: '2026-11-25T00:00:00Z', displayCurrency: 'CNY', displayZone: 'Asia/Shanghai', subscriptions: [], terms: [{ id: 't', subscriptionId: 'nope', effectiveFromLocalDate: '2026-01-01', amountMinor: 12.5, currency: 'USD', cycleUnit: 'month', cycleInterval: 1 }], fxRates: [] });
    await user.upload(input, new File([bad], 'bad.json', { type: 'application/json' }));
    expect(await screen.findByText(/备份校验未通过/)).toBeTruthy();
    expect(tab.get().data.subscriptions.length).toBe(before);
  });

  it('previews every widget style at 2×1, 2×2 and 2×4 before adding one', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /^桌面小组件/ }));
    await user.click(screen.getByRole('button', { name: '添加' }));
    const dialog = within(screen.getByRole('dialog', { name: '添加小组件' }));
    const styles = within(dialog.getByRole('radiogroup', { name: '小组件样式' }));
    const sizes = within(dialog.getByRole('radiogroup', { name: '小组件尺寸' }));
    for (const name of ['倒计时', '时间轴', '账本', '日历', '额度', '摘要']) {
      await user.click(styles.getByRole('radio', { name }));
      for (const size of ['2×1', '2×2', '2×4']) {
        await user.click(sizes.getByRole('radio', { name: size }));
        expect(dialog.getAllByRole('img', { name: new RegExp(`（${size} 小组件预览）`) })).toHaveLength(1);
      }
    }
    // Nothing changes until 添加.
    expect(tab.get().settings.widgets).toHaveLength(3);
  });

  it('quota widget shows the most urgent plan first, from the snapshot', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    // From the gateway's first answer.
    await waitFor(() => expect(tab.get().data.widgetSnapshot?.quotas).toBeDefined());
    const q = tab.get().data.widgetSnapshot?.quotas;
    expect(q?.map((x) => [x.name, x.state])).toEqual([
      ['ChatGPT Plus', 'runs_out'],
      ['Cursor Pro', 'ok'],
      ['Claude Max', 'ok'],
      ['GitHub Copilot Pro', 'ok'],
    ]);
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /^桌面小组件/ }));
    // The default home screen has a 2×2 quota widget; edit it into a 2×1 to see the pace note.
    const small = screen.getByRole('img', { name: /套餐额度（2×2 小组件预览）/ });
    expect(within(small).getAllByText(/^(ChatGPT Plus|Cursor Pro|Claude Max)$/).map((el) => el.textContent)).toEqual(['ChatGPT Plus', 'Cursor Pro', 'Claude Max']);
    expect(within(small).getByText('18%')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^编辑第 2 个小组件：额度 2×2/ }));
    await user.click(within(screen.getByRole('radiogroup', { name: '小组件尺寸' })).getByRole('radio', { name: '2×1' }));
    await user.click(screen.getByRole('button', { name: '保存' }));
    const compact = screen.getByRole('img', { name: /套餐额度（2×1 小组件预览）/ });
    expect(within(compact).getByText('ChatGPT Plus')).toBeTruthy();
    expect(within(compact).getByText('18%')).toBeTruthy();
    expect(within(compact).getByText(/用完$/)).toBeTruthy();
  });

  it('Today leads with the plan about to run out, then says when all is fine', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    const card = screen.getByRole('region', { name: /套餐额度/ });
    expect(await within(card).findByText('ChatGPT Plus')).toBeTruthy(); // after the first quota answer
    expect(within(card).getByText(/^照现在速度.+用完 · .+ 重置$/)).toBeTruthy();
    expect(within(card).getByText(/4 个够用/)).toBeTruthy();

    act(() => tab.get().updateData((d) => ({ ...d, usage: { ...d.usage, scenarioId: 'stalled' } })));
    await waitFor(() => expect(within(card).getByText('4 个套餐额度都够用')).toBeTruthy());
    expect(within(card).getByText(/^剩得最少：Cursor Pro 42%/)).toBeTruthy();
    expect(within(card).getByText(/1 个读数未知/)).toBeTruthy();
    await user.click(within(card).getByRole('button'));
    expect(screen.getByRole('radio', { name: '剩余额度' }).getAttribute('aria-checked')).toBe('true');
  });

  it('设置 → 显示样式: all at once or page by page; each page follows its own; never in a backup', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    const today = () => within(screen.getByRole('region', { name: /套餐额度/ }));
    expect(await today().findByRole('progressbar', { name: 'ChatGPT Plus 剩余额度' })).toBeTruthy();

    // The row in 常用 sums the four pages up and opens a panel of its own.
    await user.click(nav('设置'));
    const row = () => screen.getByRole('button', { name: /显示样式/ });
    expect(row().textContent).toContain('全部长条');
    expect(row().textContent).toContain('订阅、用量、概览与桌面小组件统一');
    await user.click(row());
    expect(screen.getByRole('heading', { name: '显示样式' })).toBeTruthy();
    const all = (l: string) => within(screen.getByRole('group', { name: '一键设置全部界面' })).getByRole('button', { name: new RegExp(`^全部${l}`) });
    expect(all('长条').getAttribute('aria-pressed')).toBe('true');
    expect(all('卡片').getAttribute('aria-pressed')).toBe('false');

    await user.click(all('卡片'));
    expect(tab.get().settings.layouts).toEqual({ today: 'cards', subs: 'cards', usage: 'cards', widgets: 'cards' });
    expect(all('卡片').getAttribute('aria-pressed')).toBe('true');
    for (const page of ['概览', '订阅', '用量', '桌面小组件'])
      expect(within(screen.getByRole('radiogroup', { name: `${page}显示样式` })).getByRole('radio', { name: '卡片' }).getAttribute('aria-checked')).toBe('true');

    // Usage back to bars: a mix, so neither shortcut is lit and the row says 自定义.
    await user.click(within(screen.getByRole('radiogroup', { name: '用量显示样式' })).getByRole('radio', { name: '长条' }));
    expect(tab.get().settings.layouts).toEqual({ today: 'cards', subs: 'cards', usage: 'bars', widgets: 'cards' });
    expect(all('长条').getAttribute('aria-pressed')).toBe('false');
    expect(all('卡片').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('当前：自定义')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '返回设置' }));
    expect(row().textContent).toContain('自定义');
    expect(row().textContent).toContain('卡片：概览、订阅、桌面小组件 · 长条：用量');

    await user.click(nav('概览'));
    expect(today().getByRole('img', { name: 'ChatGPT Plus 本周剩余 18%' })).toBeTruthy();
    expect(today().queryByRole('progressbar')).toBeNull();

    await user.click(nav('订阅'));
    const active = within(screen.getByRole('region', { name: '活跃' }));
    expect(active.getByRole('list').className).toContain('grid-cols-2');
    expect(active.getAllByRole('listitem')).toHaveLength(8);
    await user.click(within(active.getAllByRole('listitem').find((li) => li.textContent?.includes('Cursor Pro'))!).getByRole('button'));
    expect(screen.getByRole('dialog', { name: 'Cursor Pro' })).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.click(nav('用量'));
    expect(screen.queryByRole('list', { name: '各套餐额度' })).toBeNull();
    expect(screen.getByRole('progressbar', { name: 'ChatGPT Plus 本周剩余' })).toBeTruthy();

    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /^桌面小组件/ }));
    const widget = screen.getByRole('img', { name: /套餐额度（2×2 小组件预览）/ });
    expect(widget.querySelector('[data-quota-layout]')!.getAttribute('data-quota-layout')).toBe('cards');
    await user.click(screen.getByRole('button', { name: '返回设置' }));

    // A device preference: never in an exported backup.
    await user.click(screen.getByRole('button', { name: /导出 JSON 备份/ }));
    const text = await exported!.text();
    expect(text).not.toMatch(/layouts|quotaLayout|cards/);
  });

  it('claims unassigned usage in the mock dashboard', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    await user.click(nav('用量'));
    await user.click(screen.getByRole('radio', { name: '用量' }));
    await user.click(screen.getByRole('radio', { name: '待认领' }));
    const claims = screen.getAllByRole('button', { name: '认领' });
    expect(claims).toHaveLength(2);
    await user.click(claims[0]!);
    const dialog = screen.getByRole('dialog', { name: '认领用量' });
    await user.click(within(dialog).getByRole('radio', { name: /Claude Max/ }));
    expect(within(dialog).getByText('归属后近 4 周预览')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: /确认归属/ }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: '认领' })).toHaveLength(1));
    expect(Object.keys(tab.get().data.usage.assignments.unassigned ?? {})).toHaveLength(4);
  });

  it('opens the usage tab on what is left of each plan, most urgent first', async () => {
    const user = userEvent.setup();
    await mountApp();
    await user.click(nav('用量'));
    expect(screen.getByRole('radio', { name: '剩余额度' }).getAttribute('aria-checked')).toBe('true');
    await screen.findByText('18%'); // after the first quota answer
    const names = screen.getAllByText(/^(Claude Max|ChatGPT Plus|Gemini AI Pro|Cursor Pro|GitHub Copilot Pro)$/).map((el) => el.textContent);
    expect(names[0]).toBe('ChatGPT Plus');
    expect(screen.getByText('18%')).toBeTruthy();
    expect(screen.getByText(/^照现在速度.+用完$/)).toBeTruthy();
    expect(screen.getByText(/5 小时窗口 剩 90%/)).toBeTruthy();
    expect(screen.queryByText(/已观测用量估值/)).toBeNull();

    // A stalled source: last week's number is not shown as this week's.
    await user.click(screen.getByRole('radio', { name: '同步停滞' }));
    expect(screen.queryByText('18%')).toBeNull();
    expect(await screen.findByText(/之后已重置，等新数据/)).toBeTruthy();
    expect(screen.queryByText('18%')).toBeNull();

    await user.click(screen.getByRole('button', { name: /个订阅暂无额度数据/ }));
    expect(screen.getByText(/DeepSeek API/)).toBeTruthy();

    await user.click(screen.getByRole('radio', { name: '用量' }));
    expect(screen.getByText(/已观测用量估值/)).toBeTruthy();
  });

  it('settings is a short list; each panel opens in place and goes back', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    await user.click(nav('设置'));
    expect(screen.queryByRole('radiogroup', { name: '小组件样式' })).toBeNull();
    expect(screen.getByRole('button', { name: /手动汇率.*缺 EUR→CNY/ })).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', { name: '主题' }), 'dark');
    expect(tab.get().settings.theme).toBe('dark');

    await user.click(screen.getByRole('button', { name: /手动汇率/ }));
    expect(screen.getByRole('heading', { name: '手动汇率' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '返回设置' }));
    await user.click(screen.getByRole('button', { name: /重置与清空/ }));
    await user.click(screen.getByRole('button', { name: /清空全部订阅/ }));
    await user.click(within(screen.getByRole('dialog', { name: '清空全部订阅？' })).getByRole('button', { name: '清空' }));
    await waitFor(() => expect(tab.get().data.subscriptions).toHaveLength(0));
    expect(screen.getByRole('heading', { name: '设置' })).toBeTruthy();

    // Today's widget entry lands on the widget panel.
    await user.click(nav('概览'));
    await user.click(screen.getByRole('button', { name: /桌面小组件预览/ }));
    expect(screen.getByRole('list', { name: '桌面小组件排列' })).toBeTruthy();
  });

  it('header art: season by date on every page, geometry per page; Settings can preview another season for the session', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    const { today, settings } = tab.get();
    const season = seasonOf(today, settings.displayZone);
    const art = () => document.querySelector('main header [data-season]')!;
    for (const [name, page] of [['概览', 'today'], ['订阅', 'subs'], ['用量', 'usage'], ['设置', 'settings']] as const) {
      await user.click(nav(name));
      expect([art().getAttribute('data-season'), art().getAttribute('data-page'), art().getAttribute('aria-hidden')]).toEqual([season, page, 'true']);
      expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    }
    const other = season === 'summer' ? 'winter' : 'summer';
    // The About block at the end of Settings carries the season's line sketch too.
    expect(document.querySelector('[data-sketch]')?.getAttribute('data-sketch')).toBe(season);
    await user.selectOptions(screen.getByRole('combobox', { name: '头图季节' }), other);
    expect(art().getAttribute('data-season')).toBe(other);
    expect(document.querySelector('[data-sketch]')?.getAttribute('data-sketch')).toBe(other);
    await user.click(nav('订阅'));
    expect(art().getAttribute('data-season')).toBe(other);
    await user.click(nav('设置'));
    await user.selectOptions(screen.getByRole('combobox', { name: '头图季节' }), 'auto');
    expect(art().getAttribute('data-season')).toBe(season);
  });
});

