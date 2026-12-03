import { addDays, compareLocalDate, daysInMonth, diffDays, formatLocalDate, isValidLocalDate, parseLocalDate } from './localDate';
import { CycleUnit, LocalDate, MonthEndPolicy } from './types';

export interface CycleRule {
  anchorDay: number;
  cycleUnit: CycleUnit;
  cycleInterval: number;
  monthEndPolicy: MonthEndPolicy;
}

function assertRule(rule: CycleRule): void {
  if (!Number.isInteger(rule.cycleInterval) || rule.cycleInterval < 1) {
    throw new RangeError(`cycleInterval must be a positive integer, got ${rule.cycleInterval}`);
  }
  if (!Number.isInteger(rule.anchorDay) || rule.anchorDay < 1 || rule.anchorDay > 31) {
    throw new RangeError(`anchorDay must be 1..31, got ${rule.anchorDay}`);
  }
}

function addMonthsAnchored(from: LocalDate, months: number, anchorDay: number): LocalDate {
  const parts = parseLocalDate(from);
  const year = parts.year;
  const month = parts.month;
  const total = year * 12 + (month - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  // clamp_to_month_end: always derive from anchorDay, never from the clamped day,
  // so Jan 31 → Feb 28 → Mar 31 does not drift.
  return formatLocalDate({ year: y, month: m, day: Math.min(anchorDay, daysInMonth(y, m)) });
}

/** Advance one billing cycle. Month/year cycles re-derive the day from `anchorDay`. */
export function advanceRenewal(from: LocalDate, rule: CycleRule): LocalDate {
  assertRule(rule);
  switch (rule.cycleUnit) {
    case 'day':
      return addDays(from, rule.cycleInterval);
    case 'week':
      return addDays(from, 7 * rule.cycleInterval);
    case 'month':
      return addMonthsAnchored(from, rule.cycleInterval, rule.anchorDay);
    case 'year':
      return addMonthsAnchored(from, 12 * rule.cycleInterval, rule.anchorDay);
  }
  throw new RangeError('Invalid cycle unit');
}

/** Step one cycle back (the renewal before `from`), honouring the same anchor rules. */
export function retreatRenewal(from: LocalDate, rule: CycleRule): LocalDate {
  assertRule(rule);
  switch (rule.cycleUnit) {
    case 'day':
      return addDays(from, -rule.cycleInterval);
    case 'week':
      return addDays(from, -7 * rule.cycleInterval);
    case 'month':
      return addMonthsAnchored(from, -rule.cycleInterval, rule.anchorDay);
    case 'year':
      return addMonthsAnchored(from, -12 * rule.cycleInterval, rule.anchorDay);
  }
  throw new RangeError('Invalid cycle unit');
}

/** The next `steps` renewal dates after `start` (exclusive of `start`). */
export function renewalSequence(start: LocalDate, rule: CycleRule, steps: number): LocalDate[] {
  const out: LocalDate[] = [];
  let cur = start;
  for (let i = 0; i < steps; i++) {
    cur = advanceRenewal(cur, rule);
    out.push(cur);
  }
  return out;
}

const MAX_ITERATIONS = 10_000;

/**
 * All renewal dates in the inclusive window `[from, to]`, starting at `first`
 * (the subscription's `nextRenewalLocalDate`). Dates before `from` are skipped.
 */
export function renewalsInWindow(first: LocalDate, rule: CycleRule, from: LocalDate, to: LocalDate): LocalDate[] {
  const out: LocalDate[] = [];
  let cur = first;
  for (let i = 0; i < MAX_ITERATIONS && compareLocalDate(cur, to) <= 0; i++) {
    if (compareLocalDate(cur, from) >= 0) out.push(cur);
    cur = advanceRenewal(cur, rule);
  }
  return out;
}

/**
 * Roll a possibly-stale `nextRenewalLocalDate` forward until it is on/after `today`.
 * Used when the user has not opened the app for a while.
 */
export function rollForwardRenewal(next: LocalDate, rule: CycleRule, today: LocalDate): LocalDate {
  let cur = next;
  for (let i = 0; i < MAX_ITERATIONS && compareLocalDate(cur, today) < 0; i++) {
    cur = advanceRenewal(cur, rule);
  }
  return cur;
}

/** Approximate cycle length in days, used only for pro-rating (labelled "约" in UI). */
export function approxCycleDays(unit: CycleUnit, interval: number): number {
  switch (unit) {
    case 'day':
      return interval;
    case 'week':
      return 7 * interval;
    case 'month':
      return (365.2425 / 12) * interval;
    case 'year':
      return 365.2425 * interval;
  }
  throw new RangeError('Invalid cycle unit');
}

export interface InferredCycle {
  cycleUnit: CycleUnit;
  cycleInterval: number;
  anchorDay: number;
}

/**
 * Infers the cleanest billing cycle between a start date and the first next renewal date.
 * Prefers exact calendar year/month rules (including month-end clamp), then weeks, then days.
 */
export function inferCycleFromDates(startLocalDate: LocalDate, nextRenewalLocalDate: LocalDate): InferredCycle | null {
  if (!isValidLocalDate(startLocalDate) || !isValidLocalDate(nextRenewalLocalDate)) return null;
  const days = diffDays(startLocalDate, nextRenewalLocalDate);
  if (days <= 0) return null;
  const sp = parseLocalDate(startLocalDate);
  const np = parseLocalDate(nextRenewalLocalDate);
  const anchor = sp.day;

  const yearDiff = np.year - sp.year;
  if (yearDiff >= 1 && yearDiff <= 10) {
    const candidate = advanceRenewal(startLocalDate, {
      anchorDay: anchor,
      cycleUnit: 'year',
      cycleInterval: yearDiff,
      monthEndPolicy: 'clamp_to_month_end'
    });
    if (candidate === nextRenewalLocalDate) {
      return { cycleUnit: 'year', cycleInterval: yearDiff, anchorDay: anchor };
    }
  }

  const monthDiff = (np.year - sp.year) * 12 + (np.month - sp.month);
  if (monthDiff >= 1 && monthDiff <= 120) {
    const candidate = advanceRenewal(startLocalDate, {
      anchorDay: anchor,
      cycleUnit: 'month',
      cycleInterval: monthDiff,
      monthEndPolicy: 'clamp_to_month_end'
    });
    if (candidate === nextRenewalLocalDate) {
      return { cycleUnit: 'month', cycleInterval: monthDiff, anchorDay: anchor };
    }
  }

  if (days % 7 === 0 && days / 7 <= 120) {
    return { cycleUnit: 'week', cycleInterval: days / 7, anchorDay: np.day };
  }

  if (days <= 120) {
    return { cycleUnit: 'day', cycleInterval: days, anchorDay: np.day };
  }

  return null;
}
