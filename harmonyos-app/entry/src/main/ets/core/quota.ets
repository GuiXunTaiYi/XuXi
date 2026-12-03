import { toEpochMs } from './timezone';
import { UtcInstant } from './types';

/*
 * Plan limits ("how much of this week's allowance is left"). A reading is a
 * snapshot taken at `observedAtUtc`; it says nothing about the time after it,
 * so a stale reading or one whose window has since reset is reported as
 * unknown, never as the old number.
 */

export type PlanQuotaWindow = 'weekly' | 'monthly';
export type QuotaWindowKind = PlanQuotaWindow | 'five_hour';

/** Widgets, alerts, and the overview only use weekly/monthly limits. */
export function isAllowedQuotaWindow(window: string): boolean {
  return window === 'weekly' || window === 'monthly';
}

export interface QuotaReading {
  subscriptionId: string;
  window: QuotaWindowKind;
  /** Share of the window's limit left when read, 0..1. */
  remainingFraction: number;
  windowStartUtc: UtcInstant;
  resetAtUtc: UtcInstant;
  observedAtUtc: UtcInstant;
  /** Whether the source already marked this reading stale when it was fetched. */
  sourceStale?: boolean;
  /** Source-specific freshness limit. */
  sourceMaxAgeMs?: number;
  /** Source time minus device time at receipt, when the source supplies its clock. */
  clockOffsetMs?: number;
}

export type QuotaState = 'ok' | 'runs_out' | 'exhausted' | 'unknown';
export type QuotaUnknownReason = 'stale' | 'reset_since_reading' | 'invalid';

export interface QuotaAssessment {
  reading: QuotaReading;
  state: QuotaState;
  /** Null whenever the state is unknown: an old number is not shown as current. */
  remainingFraction: number | null;
  resetAtUtc: UtcInstant;
  /** When the limit runs out at the pace seen so far in this window (only for `runs_out`). */
  runsOutAtUtc: UtcInstant | null;
  unknownReason: QuotaUnknownReason | null;
}

const MAX_FUTURE_SKEW_MS = 5 * 60_000;

/** A reading older than this no longer describes the window. Returns -1 for unsupported kinds. */
export function quotaStaleAfterMs(window: QuotaWindowKind | string): number {
  if (window === 'five_hour') return 30 * 60_000;
  if (window === 'weekly') return 24 * 3_600_000;
  if (window === 'monthly') return 3 * 24 * 3_600_000;
  return -1;
}

function unknownAssessment(reading: QuotaReading, reason: QuotaUnknownReason): QuotaAssessment {
  return {
    reading: reading,
    state: 'unknown',
    remainingFraction: null,
    resetAtUtc: reading.resetAtUtc,
    runsOutAtUtc: null,
    unknownReason: reason
  };
}

export function assessQuota(reading: QuotaReading, nowUtc: UtcInstant | number | Date): QuotaAssessment {
  let now: number;
  try {
    now = toEpochMs(nowUtc) + (reading.clockOffsetMs ?? 0);
  } catch (_) {
    return unknownAssessment(reading, 'invalid');
  }
  const windowLimit = quotaStaleAfterMs(reading.window);
  const staleLimit = reading.sourceMaxAgeMs ?? windowLimit;
  const start = quotaInstantMs(reading.windowStartUtc);
  const reset = quotaInstantMs(reading.resetAtUtc);
  const observed = quotaInstantMs(reading.observedAtUtc);
  const rem = reading.remainingFraction;

  if (windowLimit <= 0 || staleLimit <= 0 || !Number.isFinite(staleLimit) ||
    !Number.isFinite(now) || !Number.isFinite(start) || !Number.isFinite(reset) ||
    !Number.isFinite(observed) || !Number.isFinite(rem) ||
    start >= reset || (reading.window === 'five_hour' && reset - start > 5 * 3_600_000) || rem < 0 || rem > 1 || observed < start || observed >= reset ||
    observed > now + MAX_FUTURE_SKEW_MS) {
    return unknownAssessment(reading, 'invalid');
  }
  if (now >= reset) return unknownAssessment(reading, 'reset_since_reading');
  if (reading.sourceStale || now - observed > staleLimit) return unknownAssessment(reading, 'stale');
  if (rem <= 0) {
    return {
      reading: reading,
      state: 'exhausted',
      remainingFraction: 0,
      resetAtUtc: reading.resetAtUtc,
      runsOutAtUtc: null,
      unknownReason: null
    };
  }

  // Pace: the share used so far in this window, spread over the time it took.
  const used = 1 - rem;
  const elapsed = observed - start;
  if (used > 0 && elapsed > 0) {
    const runsOut = observed + (rem * elapsed) / used;
    if (Number.isFinite(runsOut) && runsOut < reset) {
      return {
        reading: reading,
        state: 'runs_out',
        remainingFraction: rem,
        resetAtUtc: reading.resetAtUtc,
        runsOutAtUtc: new Date(Math.round(runsOut)).toISOString(),
        unknownReason: null
      };
    }
  }
  return {
    reading: reading,
    state: 'ok',
    remainingFraction: rem,
    resetAtUtc: reading.resetAtUtc,
    runsOutAtUtc: null,
    unknownReason: null
  };
}

function quotaInstantMs(value: UtcInstant): number {
  return typeof value === 'string' ? Date.parse(value.replace(/\.(\d{3})\d+Z$/, '.$1Z')) : NaN;
}

function urgencyRank(state: QuotaState): number {
  switch (state) {
    case 'exhausted': return 0;
    case 'runs_out': return 1;
    case 'ok': return 2;
    case 'unknown': return 3;
  }
}

/** Most urgent first: used up, then running out, then by share left; unknown last. */
export function compareQuotaUrgency(a: QuotaAssessment, b: QuotaAssessment): number {
  const rankDiff = urgencyRank(a.state) - urgencyRank(b.state);
  if (rankDiff !== 0) return rankDiff;
  return (a.remainingFraction ?? 1) - (b.remainingFraction ?? 1);
}

/** Below this share left, a weekly / monthly limit is worth a heads-up. */
export const QUOTA_LOW_FRACTION = 0.2;

/**
 * 0 none · 1 low · 2 runs out before the reset · 3 used up. Five-hour windows
 * never alert: they refill within hours, so a notification would mostly be noise.
 */
export type QuotaAlertLevel = 0 | 1 | 2 | 3;

export function quotaAlertLevel(a: QuotaAssessment): QuotaAlertLevel {
  if (!isAllowedQuotaWindow(a.reading.window as string)) return 0;
  if (a.state === 'exhausted') return 3;
  if (a.state === 'runs_out') return 2;
  if (a.state === 'ok' && a.remainingFraction !== null && a.remainingFraction < QUOTA_LOW_FRACTION) return 1;
  return 0;
}

/** One key per subscription window period: alerts may escalate within a period but never repeat. */
export function quotaPeriodKey(r: QuotaReading): string {
  return `${r.subscriptionId}:${r.window}:${r.resetAtUtc}`;
}

export function demoQuotaPeriodKey(scenario: string, reading: QuotaReading): string {
  return JSON.stringify(['demo', scenario, reading.subscriptionId, reading.window, reading.resetAtUtc]);
}
