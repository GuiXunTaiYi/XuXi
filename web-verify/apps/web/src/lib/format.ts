import { diffDays, formatMinor, localDateInZone, parseLocalDate, weekdayIndex, type CycleUnit, type LocalDate } from '@subpulse/core';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** `12月1日`, with the year when it differs from `today`. Absolute dates, never "relative only". */
export function fmtDate(date: LocalDate, today?: LocalDate): string {
  const p = parseLocalDate(date);
  const sameYear = today ? parseLocalDate(today).year === p.year : true;
  return sameYear ? `${p.month}月${p.day}日` : `${p.year}年${p.month}月${p.day}日`;
}

export function fmtDateWeek(date: LocalDate, today?: LocalDate): string {
  return `${fmtDate(date, today)} ${WEEKDAYS[weekdayIndex(date)]}`;
}

export function fmtRelativeDays(days: number): string {
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  if (days === 2) return '后天';
  if (days > 0) return `${days} 天后`;
  if (days === -1) return '昨天';
  return `${-days} 天前`;
}

export function fmtCycle(unit: CycleUnit, interval: number): string {
  const name = { day: '天', week: '周', month: '月', year: '年' }[unit];
  if (interval === 1) return { day: '每天', week: '每周', month: '每月', year: '每年' }[unit];
  if (unit === 'month' && interval === 3) return '每季度';
  return `每 ${interval} ${unit === 'month' ? '个月' : name}`;
}

export function fmtMoney(amountMinor: number, currency: string, opts?: { compact?: boolean }): string {
  return formatMinor(amountMinor, currency, 'zh-CN', opts);
}

/** Local wall time of a UTC instant in a zone: `11月25日 09:00`. */
export function fmtInstant(utc: string, zone: string, withDate = true): string {
  const d = new Date(utc);
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone,
    month: withDate ? 'numeric' : undefined,
    day: withDate ? 'numeric' : undefined,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const time = `${get('hour')}:${get('minute')}`;
  return withDate ? `${get('month')}月${get('day')}日 ${time}` : time;
}

/** A near-future instant for a glance: `今天 14:30`, `明天 08:00`, `周四 08:00`, else `12月1日 08:00`. */
export function fmtSoon(utc: string, zone: string, nowMs: number): string {
  const date = localDateInZone(utc, zone);
  const days = diffDays(localDateInZone(nowMs, zone), date);
  const time = fmtInstant(utc, zone, false);
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `明天 ${time}`;
  if (days > 1 && days < 7) return `${WEEKDAYS[weekdayIndex(date)]} ${time}`;
  return fmtInstant(utc, zone);
}

export function fmtAgo(utc: string, nowMs: number): string {
  const mins = Math.round((nowMs - Date.parse(utc)) / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

export const CATEGORY_LABEL = {
  chat: '对话',
  coding: '编程',
  api_credit: 'API 额度',
  infra: '基础设施',
  other: '其他',
} as const;

export const STATUS_LABEL = { active: '活跃', paused: '已暂停', canceled: '已取消' } as const;

export const DECISION_LABEL = {
  undecided: '待决定',
  keep: '继续留用',
  cancel_planned: '计划取消',
  cancel_confirmed: '已确认取消',
} as const;

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
