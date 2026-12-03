import { addDays, zonedTimeToEpochMs } from '@subpulse/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { SAMPLE_IDS } from '../../lib/sample';
import { initialState } from '../../lib/store';
import { mountStore, writeStored } from '../../test/helpers';
import { ANNOUNCEMENTS, markAllSeen } from './announcements';
import { PopupsContext } from './PopupHost';
import { popupsTakeOver, registerPopupHost } from './popupQueue';

const nav = (name: string) => within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: new RegExp(name) });
const mountWithPopups = async () => {
  const tab = await mountStore(
    <PopupsContext.Provider value>
      <App />
    </PopupsContext.Provider>,
  );
  await screen.findByText('未来 30 天预计扣款');
  return tab;
};
/** The store re-reads the clock when the page becomes visible. */
const wake = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

type Tab = Awaited<ReturnType<typeof mountWithPopups>>;
/** Only Cursor Pro, whose last cancel day is tomorrow; its "2 days before" reminder fired yesterday. */
function cursorDeadlineTomorrow(tab: Tab) {
  const { today } = tab.get();
  act(() =>
    tab.get().updateData((d) => ({
      ...d,
      subscriptions: d.subscriptions
        .filter((s) => s.id === SAMPLE_IDS.cursorPro)
        .map((s) => ({ ...s, cancelByLocalDate: addDays(today, 1), nextRenewalLocalDate: addDays(today, 2), autoRenew: false, decisionState: 'undecided', remindOffsetsDays: [2] })),
    })),
  );
}

describe('reminder popups', () => {
  // These are about reminders only. The session is decided at the first quota answer, which on a
  // slow run can land before a test sets up its deadline and would then queue the announcement.
  beforeEach(() => markAllSeen());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows a due cancel-by deadline; 留用 records the decision and it does not come back', async () => {
    const user = userEvent.setup();
    const tab = await mountWithPopups();
    cursorDeadlineTomorrow(tab);
    const dialog = await screen.findByRole('dialog', { name: 'Cursor Pro 明天是最后取消日' });
    expect(within(dialog).getByText(/^取消截止 · 明天$/)).toBeTruthy();
    expect(within(dialog).getByText(/^不取消将于 .+ 续费/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: '留用' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tab.get().data.subscriptions[0]?.decisionState).toBe('keep');
  });

  it('明天再提醒 hides it for a day, then it returns', async () => {
    const user = userEvent.setup();
    const tab = await mountWithPopups();
    cursorDeadlineTomorrow(tab);
    await user.click(within(await screen.findByRole('dialog', { name: /Cursor Pro/ })).getByRole('button', { name: '明天再提醒' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Still snoozed later today; back tomorrow after 09:00 (display zone), when the deadline is today.
    const { today, settings } = tab.get();
    vi.setSystemTime(zonedTimeToEpochMs(today, 23 * 60 + 30, settings.displayZone));
    wake();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
    vi.setSystemTime(zonedTimeToEpochMs(addDays(today, 1), 9 * 60 + 5, settings.displayZone));
    wake();
    expect(await screen.findByRole('dialog', { name: 'Cursor Pro 今天是最后取消日' })).toBeTruthy();
  });

  it('closing acknowledges it for good, also after a reload', async () => {
    const user = userEvent.setup();
    const tab = await mountWithPopups();
    cursorDeadlineTomorrow(tab);
    await user.click(within(await screen.findByRole('dialog', { name: /Cursor Pro/ })).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    wake();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(Object.keys(JSON.parse(localStorage.getItem('subpulse.popups') ?? '{}').ack ?? {})).not.toHaveLength(0);
  });

  it('a plan about to run out pops up once and leads to the quota view', async () => {
    const user = userEvent.setup();
    const tab = await mountWithPopups();
    act(() => tab.get().updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((s) => ({ ...s, remindOffsetsDays: [] })) })));
    const dialog = await screen.findByRole('dialog', { name: /^ChatGPT Plus 照现在速度.+用完$/ });
    expect(within(dialog).getByRole('progressbar')).toBeTruthy();
    expect(within(dialog).getByText(/^本周还剩 18% · .+ 重置$/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: '查看额度' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tab.get().tab).toBe('usage');
    expect(screen.getByRole('radio', { name: '剩余额度' }).getAttribute('aria-checked')).toBe('true');
  });

  it('while a popup host has focus, system notifications stay quiet', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    expect(popupsTakeOver()).toBe(false);
    const off = registerPopupHost();
    expect(popupsTakeOver()).toBe(true);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    expect(popupsTakeOver()).toBe(false);
    off();
  });
});

describe('announcements', () => {
  it('pops the newest one once in a session without reminders', async () => {
    const user = userEvent.setup();
    const state = initialState(Date.now());
    await writeStored({ ...state, data: { ...state.data, subscriptions: [], terms: [] } });
    const first = await mountStore(
      <PopupsContext.Provider value>
        <App />
      </PopupsContext.Provider>,
    );
    const dialog = await screen.findByRole('dialog', { name: ANNOUNCEMENTS[0]!.title });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
    await user.click(within(dialog).getByRole('button', { name: '知道了' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(JSON.parse(localStorage.getItem('subpulse.announcements.seen') ?? '[]')).toContain(ANNOUNCEMENTS[0]!.id);

    first.unmount();
    await mountStore(
      <PopupsContext.Provider value>
        <App />
      </PopupsContext.Provider>,
    );
    await screen.findByText('未来 30 天预计扣款');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits when the session opens with reminders', async () => {
    await mountWithPopups();
    // The sample data has a plan about to run out: that comes first, the announcement not at all this session.
    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('data-popup')).toBe('reminder');
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('settings lists announcements and previews every template; the important one has no close button', async () => {
    const user = userEvent.setup();
    await mountStore(<App />);
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /公告/ }));
    expect(screen.getByRole('button', { name: new RegExp(ANNOUNCEMENTS[0]!.title) })).toBeTruthy();
    for (const label of ['提醒 · 取消截止', '提醒 · 续费', '提醒 · 套餐额度', '公告 · 新功能']) {
      await user.click(screen.getByRole('button', { name: label }));
      const d = screen.getByRole('dialog');
      expect(within(d).getByRole('button', { name: '关闭' })).toBeTruthy();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    await user.click(screen.getByRole('button', { name: '公告 · 重要通知' }));
    const important = screen.getByRole('dialog', { name: '重要通知模板' });
    expect(within(important).queryByRole('button', { name: '关闭' })).toBeNull();
    expect(within(important).getByText('重要')).toBeTruthy();
    await user.click(within(important).getByRole('button', { name: '稍后' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
