import { formatLocalDate, parseLocalDate } from './localDate';
import { LocalDate, UtcInstant } from './types';

/**
 * IANA time-zone math using only ECMA-402 `Intl` (available in every modern JS
 * runtime, no DOM / Node APIs). Handles half-hour offsets and DST gaps/overlaps.
 */

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(zone, f);
  }
  return f;
}

/** `Date.UTC` maps years 0–99 to 1900–1999; this does not. */
function utcMs(year: number, month: number, day: number, h = 0, mi = 0, sec = 0): number {
  const d = new Date(Date.UTC(2000, month - 1, day, h, mi, sec));
  d.setUTCFullYear(year, month - 1, day);
  return d.getTime();
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function zonedParts(epochMs: number, zone: string): ZonedParts {
  const fields: ZonedParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const part of formatterFor(zone).formatToParts(new Date(epochMs))) {
    switch (part.type) {
      case 'year': fields.year = Number(part.value); break;
      case 'month': fields.month = Number(part.value); break;
      case 'day': fields.day = Number(part.value); break;
      case 'hour': fields.hour = Number(part.value) % 24; break;
      case 'minute': fields.minute = Number(part.value); break;
      case 'second': fields.second = Number(part.value); break;
    }
  }
  return fields;
}

/** Zone offset east of UTC, in minutes, at a given instant. */
export function offsetMinutesAt(epochMs: number, zone: string): number {
  const flooredMs = Math.floor(epochMs / 1000) * 1000;
  const p = zonedParts(flooredMs, zone);
  const asUtc = utcMs(p.year, p.month, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - flooredMs) / MS_PER_MINUTE);
}

export function isValidTimeZone(zone: string): boolean {
  if (typeof zone !== 'string' || zone.length === 0) return false;
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

/**
 * Convert a wall-clock time in `zone` to a UTC epoch.
 * - Ambiguous (DST fall-back overlap): the earlier instant.
 * - Non-existent (DST spring-forward gap): shifted forward by the gap length,
 *   like Temporal's `'compatible'` disambiguation (02:30 → 03:30; a skipped midnight → 01:00).
 */
export function zonedTimeToEpochMs(localDate: LocalDate, minutesOfDay: number, zone: string): number {
  const parts = parseLocalDate(localDate);
  const wall = utcMs(parts.year, parts.month, parts.day) + minutesOfDay * MS_PER_MINUTE;
  const offsets = new Set<number>([
    offsetMinutesAt(wall - MS_PER_DAY, zone),
    offsetMinutesAt(wall, zone),
    offsetMinutesAt(wall + MS_PER_DAY, zone),
  ]);
  let earliest = Infinity;
  let latest = -Infinity;
  offsets.forEach((offset: number) => {
    const instant = wall - offset * MS_PER_MINUTE;
    if (wall - offsetMinutesAt(instant, zone) * MS_PER_MINUTE === instant) earliest = Math.min(earliest, instant);
    latest = Math.max(latest, instant);
  });
  return earliest === Infinity ? latest : earliest;
}

/** Exact UTC instant of local `00:00` on `localDate` in `zone`. */
export function startOfLocalDayUtc(localDate: LocalDate, zone: string): UtcInstant {
  return new Date(zonedTimeToEpochMs(localDate, 0, zone)).toISOString();
}

export interface UtcRange { startUtc: UtcInstant; endUtc: UtcInstant }

/** Billing period `[startUtc, endUtc)` for local dates in the subscription's `billingZone`. */
export function periodToUtcRange(
  periodStartLocalDate: LocalDate,
  periodEndLocalDate: LocalDate,
  billingZone: string,
): UtcRange {
  return {
    startUtc: startOfLocalDayUtc(periodStartLocalDate, billingZone),
    endUtc: startOfLocalDayUtc(periodEndLocalDate, billingZone),
  };
}

export function toEpochMs(instant: UtcInstant | number | Date): number {
  if (typeof instant === 'number') return instant;
  if (instant instanceof Date) return instant.getTime();
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) throw new RangeError(`Invalid UTC instant: ${instant}`);
  return ms;
}

/** Local calendar date of an instant in `zone` — the dashboard's "today" uses `displayZone`. */
export function localDateInZone(instant: UtcInstant | number | Date, zone: string): LocalDate {
  const p = zonedParts(toEpochMs(instant), zone);
  return formatLocalDate({ year: p.year, month: p.month, day: p.day });
}

/** `UTC+05:30` style label. */
export function formatUtcOffset(zone: string, at: UtcInstant | number | Date = Date.now()): string {
  const total = offsetMinutesAt(toEpochMs(at), zone);
  const sign = total < 0 ? '-' : '+';
  const abs = Math.abs(total);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

const FALLBACK_ZONES = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Tokyo',
  'Asia/Singapore',
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
];

export function listTimeZones(): string[] { return FALLBACK_ZONES.slice(); }
