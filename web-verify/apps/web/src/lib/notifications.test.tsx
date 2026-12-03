import { addDays, zonedTimeToEpochMs } from '@subpulse/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { mountStore, sleep } from '../test/helpers';
import { QuotaNotifier } from '../features/usage/QuotaNotifier';
import { ReminderNotifier } from './notifications';
import { SAMPLE_IDS } from './sample';

class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
    FakeNotification.permission = 'granted';
    return 'granted';
  });
  static shown: Array<{ title: string; options?: NotificationOptions }> = [];
  constructor(title: string, options?: NotificationOptions) {
    FakeNotification.shown.push({ title, options });
  }
}

const nav = (name: string) => within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: new RegExp(name) });

async function mountWithNotifier() {
  const tab = await mountStore(
    <>
      <ReminderNotifier />
      <App />
    </>,
  );
  await screen.findByText('未来 30 天预计扣款');
  // One subscription whose only reminder is "1 day before the cancel-by date", placed
  // relative to today in the machine's own zone, so the test works in any timezone.
  const { today } = tab.get();
  act(() =>
    tab.get().updateData((d) => ({
      ...d,
      subscriptions: d.subscriptions
        .filter((s) => s.id === SAMPLE_IDS.cursorPro)
        .map((s) => ({ ...s, cancelByLocalDate: addDays(today, 2), nextRenewalLocalDate: addDays(today, 3), autoRenew: false, decisionState: 'undecided', remindOffsetsDays: [1] })),
    })),
  );
  return tab;
}

/** The store re-reads the clock when the page becomes visible. */
const wake = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));

describe('system notifications', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeNotification.permission = 'default';
    FakeNotification.shown = [];
  });

  it('explains when the browser has no notification support', async () => {
    const user = userEvent.setup();
    await mountWithNotifier();
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /提醒与日历/ }));
    expect(screen.getByText(/此浏览器不支持系统通知/)).toBeTruthy();
  });

  it('asks for permission, never replays old reminders, then delivers each due one once', async () => {
    vi.stubGlobal('Notification', FakeNotification);
    const user = userEvent.setup();
    const tab = await mountWithNotifier();
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /提醒与日历/ }));
    await user.click(screen.getByRole('switch', { name: '系统通知' }));
    expect(FakeNotification.requestPermission).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('switch', { name: '系统通知' }).getAttribute('aria-checked')).toBe('true'));
    await sleep(50);
    expect(FakeNotification.shown).toEqual([]);

    // Tomorrow 10:00 local: the reminder (tomorrow 09:00, 1 day before the cancel-by date) is due.
    const { today, settings } = tab.get();
    vi.setSystemTime(zonedTimeToEpochMs(addDays(today, 1), 10 * 60, settings.displayZone));
    wake();
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    expect(FakeNotification.shown[0]!.title).toBe('Cursor Pro：明天是最后取消日');
    expect(FakeNotification.shown[0]!.options?.tag).toBe(`${SAMPLE_IDS.cursorPro}:${addDays(today, 2)}:1`);

    wake();
    await sleep(50);
    expect(FakeNotification.shown).toHaveLength(1);
  });

  it('stays silent after being turned off', async () => {
    vi.stubGlobal('Notification', FakeNotification);
    const user = userEvent.setup();
    const tab = await mountWithNotifier();
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /提醒与日历/ }));
    const toggle = screen.getByRole('switch', { name: '系统通知' });
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    await user.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    const { today, settings } = tab.get();
    vi.setSystemTime(zonedTimeToEpochMs(addDays(today, 1), 10 * 60, settings.displayZone));
    wake();
    await sleep(50);
    expect(FakeNotification.shown).toEqual([]);
  });
});

describe('quota notifications', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeNotification.permission = 'default';
    FakeNotification.shown = [];
  });

  it('alerts once when a plan will run out before its reset, and stays quiet after', async () => {
    vi.stubGlobal('Notification', FakeNotification);
    const user = userEvent.setup();
    const tab = await mountStore(
      <>
        <QuotaNotifier />
        <App />
      </>,
    );
    await screen.findByText('未来 30 天预计扣款');
    expect(FakeNotification.shown).toEqual([]);

    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /提醒与日历/ }));
    await user.click(screen.getByRole('switch', { name: '系统通知' }));
    await waitFor(() => expect(FakeNotification.shown).toHaveLength(1));
    const [n] = FakeNotification.shown;
    expect(n!.title).toMatch(/^ChatGPT Plus：照现在速度.+用完$/);
    expect(n!.options?.body).toMatch(/^本周还剩 18%，.+ 重置。$/);
    expect(n!.options?.tag).toMatch(new RegExp(`^quota:${SAMPLE_IDS.chatgptPlus}:weekly:`));

    // Same window, later: nothing new. A 5-hour window never alerts.
    wake();
    await sleep(50);
    act(() => tab.get().updateData((d) => ({ ...d, usage: { ...d.usage, scenarioId: 'unassigned' } })));
    await sleep(50);
    expect(FakeNotification.shown).toHaveLength(1);
  });
});

