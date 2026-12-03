import { addDays, compareLocalDate } from './localDate';
import { QuotaAlertLevel, QuotaAssessment, isAllowedQuotaWindow, quotaAlertLevel, quotaPeriodKey } from './quota';
import { ReminderPlanOptions, planReminders } from './reminders';
import { localDateInZone, zonedTimeToEpochMs } from './timezone';
import { LocalDate, Subscription } from './types';

/*
 * Announcements & in-app due reminder popups (ArkTS port of Claude 48a61f0).
 * Weekly/monthly quotas only — five_hour windows are strictly excluded.
 */

export type AnnouncementIcon = 'gauge' | 'widgets' | 'bell' | 'calendar' | 'settings' | 'shield';
export type AnnouncementKind = 'whats_new' | 'important';

export interface AnnouncementHighlight {
  icon: AnnouncementIcon;
  title: string;
  detail: string;
}

export interface Announcement {
  id: string;
  kind: AnnouncementKind;
  date: LocalDate;
  version?: string;
  title: string;
  summary?: string;
  items?: AnnouncementHighlight[];
  body?: string;
  primaryLabel: string;
  primaryTab?: number; // 0=Today, 1=Subs, 2=Usage, 3=Settings; undefined=dismiss
  secondaryLabel: string;
}

export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: '2026-11-26-quota',
    kind: 'whats_new',
    date: '2026-11-26',
    title: '额度一目了然',
    summary: '这次更新主要围绕各套餐的剩余额度与桌面卡片。',
    items: [
      { icon: 'gauge', title: '剩余额度', detail: '用量页先看本周/本月还剩多少、何时重置' },
      { icon: 'widgets', title: '多样式桌面卡片', detail: '6 种独立风格卡片，2×1 / 2×2 / 2×4 可同时添加' },
      { icon: 'bell', title: '快用完时提醒', detail: '剩 20%、会提前用完、已用完各提醒一次' }
    ],
    primaryLabel: '去看看',
    primaryTab: 2,
    secondaryLabel: '知道了'
  }
];

export const TEMPLATE_IMPORTANT: Announcement = {
  id: 'template-important',
  kind: 'important',
  date: '2026-11-26',
  title: '重要通知模板',
  body: '这里放需要先看一眼再继续的说明，比如数据格式变化，或需要你手动处理的事项。主要按钮写清楚要做的事。',
  primaryLabel: '主要操作',
  secondaryLabel: '稍后'
};

export function sortedAnnouncements(list: Announcement[] = ANNOUNCEMENTS): Announcement[] {
  return list.slice().sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

export function pendingAnnouncement(seen: string[], list: Announcement[] = ANNOUNCEMENTS): Announcement | null {
  const sorted = sortedAnnouncements(list);
  for (const item of sorted) {
    if (!seen.includes(item.id)) return item;
  }
  return null;
}

export interface PopupQuotaMark {
  level: QuotaAlertLevel;
  resetAtUtc: string;
}

export interface PopupState {
  ack: Record<string, number>;
  snooze: Record<string, number>;
  quota: Record<string, PopupQuotaMark>;
}

export function emptyPopupState(): PopupState {
  return { ack: {}, snooze: {}, quota: {} };
}

export function normalizePopupState(raw?: PopupState): PopupState {
  if (!raw || typeof raw !== 'object') return emptyPopupState();
  return {
    ack: raw.ack && typeof raw.ack === 'object' ? raw.ack : {},
    snooze: raw.snooze && typeof raw.snooze === 'object' ? raw.snooze : {},
    quota: raw.quota && typeof raw.quota === 'object' ? raw.quota : {}
  };
}

export function prunePopupState(state: PopupState, nowMs: number): PopupState {
  const DAY = 24 * 3_600_000;
  const ack: Record<string, number> = {};
  const snooze: Record<string, number> = {};
  const quota: Record<string, PopupQuotaMark> = {};
  for (const key of Object.keys(state.ack)) {
    const at = state.ack[key];
    if (Number.isFinite(at) && nowMs - at < 60 * DAY) ack[key] = at;
  }
  for (const key of Object.keys(state.snooze)) {
    const until = state.snooze[key];
    if (Number.isFinite(until) && until > nowMs) snooze[key] = until;
  }
  for (const key of Object.keys(state.quota)) {
    const entry = state.quota[key];
    if (entry && Number.isFinite(Date.parse(entry.resetAtUtc)) && Date.parse(entry.resetAtUtc) > nowMs) {
      quota[key] = entry;
    }
  }
  return { ack: ack, snooze: snooze, quota: quota };
}

export const POPUP_LOOKBACK_MS = 7 * 24 * 3_600_000;
export const POPUP_MINUTES_OF_DAY = 9 * 60;

export interface ReminderPopupItem {
  kind: 'cancel_by' | 'renewal';
  key: string;
  sub: Subscription;
  occurrence: LocalDate;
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

export interface QuotaPopupInput {
  subscription: Subscription;
  lead: QuotaAssessment;
}

export function buildPopupQueue(
  subscriptions: Subscription[],
  quotaRows: QuotaPopupInput[],
  nowMs: number,
  displayZone: string,
  today: LocalDate,
  state: PopupState
): PopupItem[] {
  const live = subscriptions.filter((s) => !s.deletedAtUtc && s.status === 'active');
  const planOpts: ReminderPlanOptions = {
    nowUtc: nowMs - POPUP_LOOKBACK_MS,
    displayZone: displayZone
  };
  const planned = planReminders(live, planOpts);

  const groups = new Map<string, ReminderPopupItem>();
  for (const r of planned) {
    const fireMs = Date.parse(r.fireAtUtc);
    if (!Number.isFinite(fireMs) || fireMs > nowMs || fireMs < nowMs - POPUP_LOOKBACK_MS) continue;
    if (compareLocalDate(r.billingOccurrence, today) < 0) continue;
    const sub = live.find((s) => s.id === r.subscriptionId);
    if (!sub) continue;
    const key = `${sub.id}:${r.targetKind}:${r.billingOccurrence}`;
    let g = groups.get(key);
    if (!g) {
      g = { kind: r.targetKind, key: key, sub: sub, occurrence: r.billingOccurrence, reminderIds: [] };
      groups.set(key, g);
    }
    g.reminderIds.push(r.id);
  }

  const reminders: ReminderPopupItem[] = [];
  groups.forEach((g: ReminderPopupItem) => {
    const hasUnacked = g.reminderIds.some((id) => state.ack[id] === undefined);
    const snoozedUntil = state.snooze[g.key] ?? 0;
    if (hasUnacked && !(snoozedUntil > nowMs)) {
      reminders.push(g);
    }
  });
  reminders.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'cancel_by' ? -1 : 1;
    const dc = compareLocalDate(a.occurrence, b.occurrence);
    if (dc !== 0) return dc;
    return a.sub.name.localeCompare(b.sub.name);
  });

  const quotas: QuotaPopupItem[] = [];
  for (const row of quotaRows) {
    const a = row.lead;
    if (!a || !isAllowedQuotaWindow(a.reading.window as string)) continue;
    const level = quotaAlertLevel(a);
    const period = quotaPeriodKey(a.reading);
    const seenLevel = state.quota[period]?.level ?? 0;
    if (level === 0 || seenLevel >= level) continue;
    quotas.push({ kind: 'quota', key: `quota:${period}`, sub: row.subscription, assessment: a, level: level });
  }

  const out: PopupItem[] = [];
  for (const r of reminders) out.push(r);
  for (const q of quotas) out.push(q);
  return out;
}

export function tomorrowNineAmMs(nowMs: number, displayZone: string): number {
  const nextDate = addDays(localDateInZone(nowMs, displayZone), 1);
  return zonedTimeToEpochMs(nextDate, POPUP_MINUTES_OF_DAY, displayZone);
}
