import { diffDays, isSafeHttpUrl, termAt, type SubscriptionTerm } from '@subpulse/core';
import { CalendarClock, Gauge, Hourglass } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Popup } from '../../components/ui';
import { useActions } from '../../lib/actions';
import { fmtDate, fmtMoney, fmtRelativeDays, fmtSoon } from '../../lib/format';
import { useLiveSubscriptions } from '../../lib/selectors';
import type { TabKey } from '../../lib/state';
import { useStore } from '../../lib/store';
import { quotaPct, runsOutText } from '../usage/quotaRows';
import { useQuotaFeed } from '../../lib/quotaFeed';
import { markAllSeen, pendingAnnouncement, useSeenAnnouncements, type Announcement } from './announcements';
import { AnnouncementCard, ReminderCard } from './PopupCards';
import { acknowledge, buildPopupQueue, registerPopupHost, snoozeUntilTomorrow, usePopupState, type PopupItem } from './popupQueue';

/** On only in the real app (main.tsx); tests render <App /> without popups unless they opt in. */
export const PopupsContext = createContext(false);

const WINDOW_WORD = { weekly: '本周', monthly: '本月', five_hour: '5 小时' } as const;

type Card = Parameters<typeof ReminderCard>[0];

/** The reminder template filled in for one queue item. */
function reminderCardFor(
  item: PopupItem,
  ctx: { today: string; nowMs: number; zone: string; terms: readonly SubscriptionTerm[] },
  act: { done: () => void; snooze: () => void; go: (tab: TabKey) => void; keep: () => void },
): Omit<Card, 'titleId' | 'position'> {
  if (item.kind === 'quota') {
    const a = item.assessment;
    const win = WINDOW_WORD[a.reading.window];
    const tone = item.level === 3 ? 'danger' : 'warning';
    const title =
      item.level === 3
        ? `${item.sub.name} ${win}额度已用完`
        : item.level === 2
          ? `${item.sub.name} ${runsOutText(a, ctx.zone, ctx.nowMs)}`
          : `${item.sub.name} ${win}额度只剩 ${quotaPct(a.remainingFraction ?? 0)}`;
    return {
      icon: <Gauge size={17} />,
      tone,
      eyebrow: `套餐额度 · ${win}`,
      title,
      bar: { value: a.remainingFraction ?? 0, tone },
      detail: `${win}还剩 ${quotaPct(a.remainingFraction ?? 0)} · ${fmtSoon(a.resetAtUtc, ctx.zone, ctx.nowMs)} 重置`,
      primary: { label: '查看额度', onClick: () => act.go('usage') },
      secondary: { label: '知道了', onClick: act.done },
      onClose: act.done,
    };
  }
  const days = diffDays(ctx.today, item.occurrence);
  const when = fmtRelativeDays(days);
  const sub = item.sub;
  if (item.kind === 'cancel_by') {
    const term = termAt(sub.id, ctx.terms, sub.nextRenewalLocalDate);
    const link = sub.cancelActionUrl && isSafeHttpUrl(sub.cancelActionUrl) ? sub.cancelActionUrl : null;
    return {
      icon: <Hourglass size={17} />,
      tone: 'warning',
      eyebrow: `取消截止 · ${when}`,
      title: `${sub.name} ${when}是最后取消日`,
      detail: `不取消将于 ${fmtDate(sub.nextRenewalLocalDate, ctx.today)} 续费${term ? ` ${fmtMoney(term.amountMinor, term.currency)}` : ''}`,
      primary: link ? { label: '去取消', href: link, onClick: act.done } : { label: '查看订阅', onClick: () => act.go('subs') },
      secondary: { label: '留用', onClick: act.keep },
      onSnooze: act.snooze,
      onClose: act.done,
    };
  }
  const term = termAt(sub.id, ctx.terms, item.occurrence);
  return {
    icon: <CalendarClock size={17} />,
    tone: 'neutral',
    eyebrow: `续费 · ${when}`,
    title: `${sub.name} ${when}续费`,
    detail: `${fmtDate(item.occurrence, ctx.today)} 预计扣款${term ? ` ${fmtMoney(term.amountMinor, term.currency)}` : ''}`,
    primary: { label: '知道了', onClick: act.done },
    secondary: { label: '查看订阅', onClick: () => act.go('subs') },
    onSnooze: act.snooze,
    onClose: act.done,
  };
}

/**
 * Shows due reminders one at a time, then (in a session that opened without any)
 * the newest unseen announcement. Mounted inside the app screen.
 */
export function PopupHost() {
  const enabled = useContext(PopupsContext);
  return enabled ? <PopupHostInner /> : null;
}

function PopupHostInner() {
  const { ready, nowMs, today, settings, data, setTab } = useStore();
  const actions = useActions();
  const live = useLiveSubscriptions();
  const { readings: quotas, status: feedStatus, checkedAtMs } = useQuotaFeed();
  // Quota reminders count too: decide the session only once the first quota answer (or failure) is in.
  const quotasSettled = checkedAtMs !== null || feedStatus === 'error';
  const state = usePopupState();
  const seen = useSeenAnnouncements();
  const titleId = useId();
  const handled = useRef(0);
  // Announcements wait for a session that opens without reminders: urgent things first.
  const [session, setSession] = useState<'unknown' | 'reminders' | 'announcement'>('unknown');

  useEffect(() => registerPopupHost(), []);

  const queue = useMemo(
    () => (ready ? buildPopupQueue({ subscriptions: live, quotas, nowMs, displayZone: settings.displayZone, today, state }) : []),
    [ready, live, quotas, nowMs, settings.displayZone, today, state],
  );
  useEffect(() => {
    if (ready && quotasSettled && session === 'unknown') setSession(queue.length > 0 ? 'reminders' : 'announcement');
  }, [ready, quotasSettled, session, queue.length]);

  const item = queue[0];
  if (item) {
    const done = () => {
      handled.current++;
      acknowledge(item, Date.now());
    };
    const card = reminderCardFor(
      item,
      { today, nowMs, zone: settings.displayZone, terms: data.terms },
      {
        done,
        snooze: () => {
          handled.current++;
          if (item.kind !== 'quota') snoozeUntilTomorrow(item, Date.now(), settings.displayZone);
        },
        go: (tab) => {
          done();
          setTab(tab);
        },
        keep: () => {
          done();
          actions.setDecision(item.sub.id, 'keep');
        },
      },
    );
    const total = handled.current + queue.length;
    return (
      <Popup open onEscape={card.onClose} labelledBy={titleId} testId="reminder">
        <ReminderCard key={item.key} titleId={titleId} {...card} position={total > 1 ? `${handled.current + 1} / ${total}` : undefined} />
      </Popup>
    );
  }

  const announcement = session === 'announcement' ? pendingAnnouncement(seen) : null;
  if (!announcement) return null;
  return <AnnouncementPopup a={announcement} titleId={titleId} onDone={() => markAllSeen()} onGo={setTab} />;
}

export function AnnouncementPopup({ a, titleId, onDone, onGo }: { a: Announcement; titleId: string; onDone: () => void; onGo: (tab: TabKey, anchor?: string) => void }) {
  const important = a.kind === 'important';
  const primary = () => {
    onDone();
    if (a.primary.action.type === 'tab') onGo(a.primary.action.tab, a.primary.action.anchor);
  };
  return (
    <Popup open onEscape={onDone} backdropCloses={!important} labelledBy={titleId} testId="announcement">
      <AnnouncementCard titleId={titleId} a={a} onPrimary={primary} onSecondary={onDone} onClose={important ? undefined : onDone} />
    </Popup>
  );
}
