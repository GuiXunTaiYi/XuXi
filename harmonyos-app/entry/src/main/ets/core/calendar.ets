import { containsSecretLike, redactSecrets, safeActionUrl } from './backup';
import { advanceRenewal } from './cycle';
import { STORE_OFFLINE } from './edition';
import { addDays, compareLocalDate } from './localDate';
import { minorToDecimalString } from './money';
import { isReminderEligible } from './reminders';
import { cycleRuleOf, isBillable, termAt } from './terms';
import { localDateInZone, toEpochMs } from './timezone';
import { LocalDate, Subscription, SubscriptionTerm } from './types';

/*
 * iCalendar (RFC 5545) export — the `calendar_fallback` reminder backend.
 * A web app cannot schedule notifications while it is closed, but the user's
 * calendar can: every renewal and cancel-by date becomes an all-day event with
 * alarms at 09:00 local time, `remindOffsetsDays` before the date.
 */

export interface CalendarExportOptions {
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  nowUtc: string | number | Date;
  /** Renewals are listed up to this many days ahead (default 365). */
  horizonDays?: number;
  /** Cap per subscription so a daily plan cannot flood the calendar (default 24). */
  maxRenewalsPerSubscription?: number;
  /** Alarm wall-clock time, minutes after local midnight (default 09:00). */
  alarmMinutesOfDay?: number;
  /** "Today" for the export window. */
  todayLocalDate: LocalDate;
}

export interface CalendarEventPlan {
  uid: string;
  subscriptionId: string;
  kind: 'renewal' | 'cancel_by';
  localDate: LocalDate;
  summary: string;
  description: string;
  alarmOffsetsDays: number[];
}

const ymd = (d: LocalDate) => d.replace(/-/g, '');

function utcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** TEXT value escaping (RFC 5545 §3.3.11). */
export function escapeIcsText(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** UTF-8 byte length of one code point (no TextEncoder: core stays runtime-neutral). */
function utf8Bytes(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}
function utf8Length(s: string): number {
  let length = 0;
  for (const ch of s) length += utf8Bytes(ch);
  return length;
}

/** Fold a content line at 75 octets without splitting a UTF-8 character (§3.1). */
export function foldIcsLine(line: string): string {
  if (utf8Length(line) <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  let curBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = utf8Bytes(ch);
    if (curBytes + b > limit) {
      parts.push(cur);
      cur = '';
      curBytes = 0;
      limit = 74; // continuation lines start with one space
    }
    cur += ch;
    curBytes += b;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

/**
 * Alarm trigger relative to the all-day event start (local midnight) for
 * "`offsetDays` days before, at `minutes` past midnight".
 */
export function alarmTrigger(offsetDays: number, minutes: number): string {
  const total = minutes - offsetDays * 1440;
  const sign = total < 0 ? '-' : '';
  const abs = Math.abs(total);
  const days = Math.floor(abs / 1440);
  const hours = Math.floor((abs % 1440) / 60);
  const mins = abs % 60;
  const time = hours || mins ? `T${hours ? `${hours}H` : ''}${mins ? `${mins}M` : ''}` : '';
  return `${sign}P${days ? `${days}D` : ''}${time || (days ? '' : 'T0M')}`;
}

const safeName = (s: Subscription) => redactSecrets(s.name);

function calendarId(id: string): string {
  if (!containsSecretLike(id)) return id;
  // Use stable pseudonyms for iCalendar deduplication of legacy IDs containing credentials.
  let hash = 2166136261;
  for (let index = 0; index < id.length; index++) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
  return 'sub-' + (hash >>> 0).toString(16);
}

/** The events an export would contain, in date order (pure, for tests and previews). */
export function planCalendarEvents(opts: CalendarExportOptions): CalendarEventPlan[] {
  const horizon = addDays(opts.todayLocalDate, opts.horizonDays ?? 365);
  const cap = opts.maxRenewalsPerSubscription ?? 24;
  const exportCredit = STORE_OFFLINE ? '由 续汐 导出' : '由 SubPulse 导出';
  const out: CalendarEventPlan[] = [];

  for (const sub of opts.subscriptions) {
    if (!isReminderEligible(sub)) continue;
    const offsets = Array.from(new Set<number>(sub.remindOffsetsDays.filter((d) => Number.isInteger(d) && d >= 0))).sort((a, b) => b - a);
    const link = safeActionUrl(sub.cancelActionUrl);
    // "Already over" is judged in the provider's zone, like the roll-forward.
    const billingToday = localDateInZone(opts.nowUtc, sub.billingZone);

    if (sub.cancelByLocalDate && sub.decisionState !== 'keep' && compareLocalDate(sub.cancelByLocalDate, billingToday) >= 0) {
      out.push({
        uid: `${calendarId(sub.id)}-cancel-${ymd(sub.cancelByLocalDate)}@subpulse`,
        subscriptionId: sub.id,
        kind: 'cancel_by',
        localDate: sub.cancelByLocalDate,
        summary: `最后取消日：${safeName(sub)}`,
        description: [`今天是最后可取消日，不想续费请今天内取消；下次续费 ${sub.nextRenewalLocalDate}。`, link ? `退订入口：${link}` : null, exportCredit].filter(Boolean).join('\n'),
        alarmOffsetsDays: offsets,
      });
    }

    if (!isBillable(sub)) continue;
    let cur = sub.nextRenewalLocalDate;
    let emitted = 0;
    for (let i = 0; emitted < cap && i < cap * 4 && compareLocalDate(cur, horizon) <= 0; i++) {
      const term = termAt(sub.id, opts.terms, cur);
      if (!term) break;
      if (compareLocalDate(cur, billingToday) >= 0) {
        out.push({
          uid: `${calendarId(sub.id)}-renewal-${ymd(cur)}@subpulse`,
          subscriptionId: sub.id,
          kind: 'renewal',
          localDate: cur,
          summary: `${safeName(sub)} 续费 ${term.currency} ${minorToDecimalString(term.amountMinor, term.currency)}`,
          description: ['预计扣款（按当日生效的价格版本），并非已扣款记录。', link ? `管理订阅：${link}` : null, exportCredit].filter(Boolean).join('\n'),
          // Only the next renewal carries alarms; later ones are for overview.
          alarmOffsetsDays: emitted === 0 ? offsets : [],
        });
        emitted++;
      }
      cur = advanceRenewal(cur, cycleRuleOf(sub, term));
    }
  }
  return out.sort((a, b) => compareLocalDate(a.localDate, b.localDate) || (a.kind === b.kind ? (a.uid < b.uid ? -1 : 1) : a.kind === 'cancel_by' ? -1 : 1));
}

/** Serialize to an `.ics` document (CRLF line endings, folded lines). */
export function buildIcsCalendar(opts: CalendarExportOptions): string {
  const minutes = opts.alarmMinutesOfDay ?? 9 * 60;
  const stamp = utcStamp(toEpochMs(opts.nowUtc));
  const lines: string[] = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    STORE_OFFLINE ? 'PRODID:-//Xuxi//Subscription Reminders//ZH' : 'PRODID:-//SubPulse//Subscriptions//ZH',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    STORE_OFFLINE ? 'X-WR-CALNAME:续汐 订阅提醒' : 'X-WR-CALNAME:SubPulse 订阅'
  ];
  for (const ev of planCalendarEvents(opts)) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${ev.uid}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(ev.localDate)}`,
      `DTEND;VALUE=DATE:${ymd(addDays(ev.localDate, 1))}`,
      `SUMMARY:${escapeIcsText(ev.summary)}`,
      `DESCRIPTION:${escapeIcsText(ev.description)}`,
      'TRANSP:TRANSPARENT',
      `CATEGORIES:${ev.kind === 'cancel_by' ? '取消截止' : '续费'}`,
    );
    for (const d of ev.alarmOffsetsDays) {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeIcsText(ev.summary)}`, `TRIGGER:${alarmTrigger(d, minutes)}`, 'END:VALARM');
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.map((line) => foldIcsLine(line)).join('\r\n')}\r\n`;
}
