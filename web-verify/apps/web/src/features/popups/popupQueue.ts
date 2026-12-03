import {
  addDays,
  compareLocalDate,
  dueReminders,
  localDateInZone,
  quotaAlertLevel,
  quotaPeriodKey,
  type LocalDate,
  type QuotaAlertLevel,
  type QuotaAssessment,
  type QuotaReading,
  type Subscription,
  zonedTimeToEpochMs,
} from '@subpulse/core';
import { useSyncExternalStore } from 'react';
import { quotaRows } from '../usage/quotaRows';

/*
 * In-app popups for reminders that are due now. What the user already handled
 * (acknowledged, snoozed, or the quota level they saw) is per device, like the
 * notification cursor: it is about this screen, not the subscription data.
 */

const KEY = 'subpulse.popups';
const DAY = 24 * 3_600_000;
/** A reminder that fired longer ago than this is no longer news. */
export const POPUP_LOOKBACK_MS = 7 * DAY;

export interface PopupState {
  /** Reminder id → when it was acknowledged. */
  ack: Record<string, number>;
  /** Target key → snoozed until. */
  snooze: Record<string, number>;
  /** Quota window period → the highest alert level already shown. */
  quota: Record<string, { level: QuotaAlertLevel; resetAtUtc: string }>;
}

const EMPTY: PopupState = { ack: {}, snooze: {}, quota: {} };

function readRaw(): string {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

function parse(raw: string): PopupState {
  try {
    const v = JSON.parse(raw || '{}') as Partial<PopupState>;
    const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
    return { ack: obj(v.ack) as PopupState['ack'], snooze: obj(v.snooze) as PopupState['snooze'], quota: obj(v.quota) as PopupState['quota'] };
  } catch {
    return EMPTY;
  }
}

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
function subscribe(l: () => void) {
  listeners.add(l);
  // Another tab handled a popup: hide it here too.
  const onStorage = (e: StorageEvent) => e.key === KEY && l();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

export function usePopupState(): PopupState {
  const raw = useSyncExternalStore(subscribe, readRaw, () => '');
  return parse(raw);
}

/** Apply a change, dropping entries that no longer matter. */
export function updatePopupState(nowMs: number, fn: (s: PopupState) => void) {
  const s = parse(readRaw());
  fn(s);
  for (const [k, at] of Object.entries(s.ack)) if (!(nowMs - at < 60 * DAY)) delete s.ack[k];
  for (const [k, until] of Object.entries(s.snooze)) if (!(until > nowMs)) delete s.snooze[k];
  for (const [k, v] of Object.entries(s.quota)) if (!(Date.parse(v?.resetAtUtc) > nowMs)) delete s.quota[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked: popups may show again next time, nothing worse */
  }
  emit();
}

export interface ReminderPopupItem {
  kind: 'cancel_by' | 'renewal';
  /** Subscription + kind + date: several offsets of one deadline share it. */
  key: string;
  sub: Subscription;
  occurrence: LocalDate;
  /** Every fired reminder for this target; acknowledging the popup covers them all. */
  reminderIds: string[];
}

export interface QuotaPopupItem {
  kind: 'quota';
  key: string;
  sub: Subscription;
  assessment: QuotaAssessment;
  level: QuotaAlertLevel;
}

export type PopupItem = ReminderPopupItem | QuotaPopupItem;

/** What should pop up now, most urgent first: deadlines, renewals, then plan limits. */
export function buildPopupQueue(input: {
  subscriptions: readonly Subscription[];
  quotas: readonly QuotaReading[];
  nowMs: number;
  displayZone: string;
  today: LocalDate;
  state: PopupState;
}): PopupItem[] {
  const { nowMs, state } = input;
  const groups = new Map<string, ReminderPopupItem>();
  for (const r of dueReminders(input.subscriptions, { fromUtc: nowMs - POPUP_LOOKBACK_MS, toUtc: nowMs, displayZone: input.displayZone })) {
    if (compareLocalDate(r.billingOccurrence, input.today) < 0) continue;
    const sub = input.subscriptions.find((s) => s.id === r.subscriptionId);
    if (!sub) continue;
    const key = `${sub.id}:${r.targetKind}:${r.billingOccurrence}`;
    const g = groups.get(key) ?? { kind: r.targetKind, key, sub, occurrence: r.billingOccurrence, reminderIds: [] };
    g.reminderIds.push(r.id);
    groups.set(key, g);
  }
  const reminders = [...groups.values()]
    .filter((g) => g.reminderIds.some((id) => !(id in state.ack)) && !((state.snooze[g.key] ?? 0) > nowMs))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'cancel_by' ? -1 : 1) || compareLocalDate(a.occurrence, b.occurrence) || a.sub.name.localeCompare(b.sub.name));

  const quota: QuotaPopupItem[] = [];
  for (const row of quotaRows(input.quotas, input.subscriptions, nowMs)) {
    const a = row.main;
    if (!a) continue;
    const level = quotaAlertLevel(a);
    const period = quotaPeriodKey(a.reading);
    if (level === 0 || (state.quota[period]?.level ?? 0) >= level) continue;
    quota.push({ kind: 'quota', key: `quota:${period}`, sub: row.sub, assessment: a, level });
  }
  return [...reminders, ...quota];
}

/** Mark a popup as handled so it does not come back (a later, closer reminder still will). */
export function acknowledge(item: PopupItem, nowMs: number) {
  updatePopupState(nowMs, (s) => {
    if (item.kind === 'quota') s.quota[quotaPeriodKey(item.assessment.reading)] = { level: item.level, resetAtUtc: item.assessment.resetAtUtc };
    else {
      for (const id of item.reminderIds) s.ack[id] = nowMs;
      delete s.snooze[item.key];
    }
  });
}

/** Reminders go out at 09:00 in the display zone; a snoozed one comes back at the same time. */
export const POPUP_MINUTES_OF_DAY = 9 * 60;

/** "明天再提醒": hide this deadline until tomorrow 09:00 (display zone), not merely 24 hours. */
export function snoozeUntilTomorrow(item: ReminderPopupItem, nowMs: number, displayZone: string) {
  const until = zonedTimeToEpochMs(addDays(localDateInZone(nowMs, displayZone), 1), POPUP_MINUTES_OF_DAY, displayZone);
  updatePopupState(nowMs, (s) => {
    s.snooze[item.key] = until;
  });
}

/*
 * While a popup host is on screen and the app has focus, the popup is the
 * reminder: system notifications stay quiet so nothing arrives twice.
 */
let hosts = 0;
export function registerPopupHost(): () => void {
  hosts++;
  return () => {
    hosts--;
  };
}
export function popupsTakeOver(): boolean {
  return hosts > 0 && typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();
}
