import type { LocalDate } from '@subpulse/core';
import { useSyncExternalStore } from 'react';
import type { TabKey } from '../../lib/state';

/*
 * Announcements ship with the app: add an entry here when releasing. Each one
 * pops up once per device (newest only; older unseen ones go straight to the
 * list in Settings → 公告). To fetch them from a server later, replace
 * `ANNOUNCEMENTS` with that source and keep the same shape.
 */

export type AnnouncementIcon = 'gauge' | 'widgets' | 'bell' | 'calendar' | 'settings' | 'shield';

export type AnnouncementAction = { type: 'tab'; tab: TabKey; anchor?: string } | { type: 'dismiss' };

export interface Announcement {
  id: string;
  /** `whats_new`: closable sheet of highlights. `important`: must be answered with a button. */
  kind: 'whats_new' | 'important';
  date: LocalDate;
  version?: string;
  title: string;
  summary?: string;
  /** Up to three highlights (what's new). */
  items?: Array<{ icon: AnnouncementIcon; title: string; detail: string }>;
  /** A few sentences (important notices). */
  body?: string;
  primary: { label: string; action: AnnouncementAction };
  secondaryLabel: string;
}

export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: '2026-11-26-quota',
    kind: 'whats_new',
    date: '2026-11-26',
    title: '额度一目了然',
    summary: '这次更新主要围绕各套餐的剩余额度。',
    items: [
      { icon: 'gauge', title: '剩余额度', detail: '用量页先看本周还剩多少、何时重置' },
      { icon: 'widgets', title: '额度小组件', detail: '2×1 / 2×2 / 2×4 三种尺寸' },
      { icon: 'bell', title: '快用完时提醒', detail: '剩 20%、会提前用完、已用完各提醒一次' },
    ],
    primary: { label: '去看看', action: { type: 'tab', tab: 'usage' } },
    secondaryLabel: '知道了',
  },
];

/** Template previews (Settings → 公告); never published. */
export const TEMPLATE_IMPORTANT: Announcement = {
  id: 'template-important',
  kind: 'important',
  date: '2026-11-26',
  title: '重要通知模板',
  body: '这里放需要先看一眼再继续的说明，比如数据格式变化，或需要你手动处理的事项。主要按钮写清楚要做的事。',
  primary: { label: '主要操作', action: { type: 'dismiss' } },
  secondaryLabel: '稍后',
};

const SEEN_KEY = 'subpulse.announcements.seen';

function readRaw(): string {
  try {
    return localStorage.getItem(SEEN_KEY) ?? '';
  } catch {
    return '';
  }
}
function parseSeen(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useSeenAnnouncements(): string[] {
  return parseSeen(useSyncExternalStore(subscribe, readRaw, () => ''));
}

/** Newest first. */
export const sortedAnnouncements = (list: readonly Announcement[] = ANNOUNCEMENTS) => [...list].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

/** The one to pop up: the newest the device has not seen. */
export function pendingAnnouncement(seen: readonly string[], list: readonly Announcement[] = ANNOUNCEMENTS): Announcement | null {
  return sortedAnnouncements(list).find((a) => !seen.includes(a.id)) ?? null;
}

/** After the newest one is answered, older unseen ones count as seen too: they stay in the list, they don't queue up. */
export function markAllSeen(list: readonly Announcement[] = ANNOUNCEMENTS) {
  const next = [...new Set([...parseSeen(readRaw()), ...list.map((a) => a.id)])];
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: it may show again next time */
  }
  listeners.forEach((l) => l());
}
