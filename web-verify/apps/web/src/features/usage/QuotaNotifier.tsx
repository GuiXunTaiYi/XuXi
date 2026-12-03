import { quotaAlertLevel, quotaPeriodKey, type QuotaAlertLevel, type QuotaAssessment } from '@subpulse/core';
import { useEffect } from 'react';
import { fmtSoon } from '../../lib/format';
import { showSystemNotification, useNotificationPref } from '../../lib/notifications';
import { useLiveSubscriptions } from '../../lib/selectors';
import { useStore } from '../../lib/store';
import { popupsTakeOver } from '../popups/popupQueue';
import { quotaPct, quotaRows, runsOutText } from './quotaRows';
import { useQuotaFeed } from '../../lib/quotaFeed';

/*
 * Heads-up when a weekly / monthly plan limit gets low, will run out before its
 * reset, or is used up. Each subscription window period alerts at most once per
 * level (low → runs out → used up), so a new week starts fresh and nothing
 * repeats. What was sent is per device, like the reminder cursor.
 */

const SENT_KEY = 'subpulse.notify.quota';

type Sent = Record<string, { level: QuotaAlertLevel; resetAtUtc: string }>;

function readSent(): Sent {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SENT_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Sent) : {};
  } catch {
    return {};
  }
}
function writeSent(v: Sent) {
  try {
    localStorage.setItem(SENT_KEY, JSON.stringify(v));
  } catch {
    /* storage blocked: alerts may repeat on the next load, nothing worse */
  }
}

const WINDOW_WORD = { weekly: '本周', monthly: '本月', five_hour: '5 小时' } as const;

export function quotaAlertText(name: string, a: QuotaAssessment, level: QuotaAlertLevel, zone: string, nowMs: number): { title: string; body: string } {
  const win = WINDOW_WORD[a.reading.window];
  const reset = `${fmtSoon(a.resetAtUtc, zone, nowMs)} 重置`;
  if (level === 3) return { title: `${name}：${win}额度已用完`, body: `${reset}。` };
  if (level === 2) return { title: `${name}：${runsOutText(a, zone, nowMs)}`, body: `${win}还剩 ${quotaPct(a.remainingFraction!)}，${reset}。` };
  return { title: `${name}：${win}额度只剩 ${quotaPct(a.remainingFraction!)}`, body: `${reset}，照现在速度够用。` };
}

/** Mount once inside the store, next to ReminderNotifier. */
export function QuotaNotifier() {
  const { ready, nowMs, settings } = useStore();
  const { readings: quotas } = useQuotaFeed();
  const live = useLiveSubscriptions();
  const { active } = useNotificationPref();

  useEffect(() => {
    if (!ready || !active) return;
    const sent = readSent();
    let changed = false;
    for (const [k, v] of Object.entries(sent)) {
      if (!(Date.parse(v?.resetAtUtc) > nowMs)) {
        delete sent[k];
        changed = true;
      }
    }
    for (const row of quotaRows(quotas, live, nowMs)) {
      for (const a of [row.main, row.fiveHour]) {
        if (!a) continue;
        const level = quotaAlertLevel(a);
        const key = quotaPeriodKey(a.reading);
        if (level === 0 || (sent[key]?.level ?? 0) >= level) continue;
        sent[key] = { level, resetAtUtc: a.resetAtUtc };
        changed = true;
        const { title, body } = quotaAlertText(row.sub.name, a, level, settings.displayZone, nowMs);
        // Recorded either way: the in-app popup covers it while the app is in front.
        if (!popupsTakeOver()) void showSystemNotification(title, body, `quota:${key}`);
      }
    }
    if (changed) writeSent(sent);
  }, [ready, active, nowMs, quotas, live, settings.displayZone]);

  return null;
}
