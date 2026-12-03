import { diffDays, dueReminders, termAt, type ReminderSchedule, type Subscription, type SubscriptionTerm } from '@subpulse/core';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { fmtDate, fmtMoney } from './format';
import { popupsTakeOver } from '../features/popups/popupQueue';
import { useLiveSubscriptions } from './selectors';
import { useStore } from './store';

/*
 * System notifications for the reminder plan. A web page cannot schedule
 * anything once it is closed, so this delivers reminders while SubPulse is open
 * (foreground or a background tab) and catches up on ones that fell due in the
 * last 24 h when it is opened again. Calendar export (.ics) is the reliable path.
 *
 * Both the on/off choice and the last-check time are per device: permission is
 * granted per browser, so neither belongs in synced data or backups.
 */

const PREF_KEY = 'subpulse.notify';
const LAST_KEY = 'subpulse.notify.lastCheck';
const CATCH_UP_MS = 24 * 3600_000;

export type NotifySupport = 'unsupported' | NotificationPermission;

export function notificationSupport(): NotifySupport {
  return typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage blocked: notifications simply stay off */
  }
}

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => `${read(PREF_KEY) === '1' ? 'on' : 'off'}|${notificationSupport()}`;

export function useNotificationPref() {
  const state = useSyncExternalStore(subscribe, snapshot, () => 'off|unsupported');
  const [pref, support] = state.split('|') as ['on' | 'off', NotifySupport];
  const enable = useCallback(async (): Promise<NotifySupport> => {
    if (notificationSupport() === 'unsupported') return 'unsupported';
    const result = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (result === 'granted') {
      write(PREF_KEY, '1');
      // Start from now: turning this on never replays old reminders.
      write(LAST_KEY, new Date().toISOString());
    }
    emit();
    return result;
  }, []);
  const disable = useCallback(() => {
    write(PREF_KEY, null);
    emit();
  }, []);
  return { active: pref === 'on' && support === 'granted', pref, support, enable, disable };
}

export function reminderText(r: ReminderSchedule, sub: Subscription, terms: readonly SubscriptionTerm[], today: string): { title: string; body: string } {
  const days = diffDays(today, r.billingOccurrence);
  const when = days <= 0 ? '今天' : days === 1 ? '明天' : `${days} 天后`;
  if (r.targetKind === 'cancel_by') {
    return {
      title: `${sub.name}：${when}是最后取消日`,
      body: `不想续费请在 ${fmtDate(r.billingOccurrence, today)} 前取消，下次续费 ${fmtDate(sub.nextRenewalLocalDate, today)}。`,
    };
  }
  const term = termAt(sub.id, terms, r.billingOccurrence);
  return {
    title: `${sub.name}：${when}续费`,
    body: `${fmtDate(r.billingOccurrence, today)} 预计扣款${term ? ` ${fmtMoney(term.amountMinor, term.currency)}` : ''}。`,
  };
}

export async function showSystemNotification(title: string, body: string, tag: string): Promise<void> {
  // `tag` collapses duplicates when several tabs deliver the same reminder.
  const options: NotificationOptions = { body, tag, icon: '/icon-192.png', badge: '/favicon-32.png', data: { url: '/' } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) {
      await reg.showNotification(title, options);
      return;
    }
  } catch {
    /* fall through to the page-level API */
  }
  new Notification(title, options);
}

/** Mount once inside the store: delivers due reminders while the app is open. */
export function ReminderNotifier() {
  const { nowMs, data, settings, today, ready } = useStore();
  const live = useLiveSubscriptions();
  const { active } = useNotificationPref();

  useEffect(() => {
    if (!ready || !active) return;
    const last = Date.parse(read(LAST_KEY) ?? '');
    // The cursor only moves forward: a clock sample older than the cursor (e.g. the store's
    // 30 s tick lagging behind the moment notifications were enabled) changes nothing.
    if (!Number.isNaN(last) && last >= nowMs) return;
    write(LAST_KEY, new Date(nowMs).toISOString());
    if (Number.isNaN(last)) return;
    const from = Math.max(last, nowMs - CATCH_UP_MS);
    const due = dueReminders(live, { fromUtc: from, toUtc: nowMs, displayZone: settings.displayZone });
    for (const r of due) {
      const sub = live.find((s) => s.id === r.subscriptionId);
      if (!sub) continue;
      const { title, body } = reminderText(r, sub, data.terms, today);
      // On screen and focused, the in-app popup is the reminder; the cursor still moves so nothing repeats later.
      if (!popupsTakeOver()) void showSystemNotification(title, body, r.id);
    }
  }, [ready, active, nowMs, live, data.terms, settings.displayZone, today]);

  return null;
}
