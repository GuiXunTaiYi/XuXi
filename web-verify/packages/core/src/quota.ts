import { toEpochMs } from './timezone';
import type { UtcInstant } from './types';

/*
 * Plan limits ("how much of this week's allowance is left"). Many AI plans cap
 * use per rolling 5-hour window and per week (or month). A reading is a snapshot
 * taken at `observedAtUtc`; it says nothing about the time after it, so a stale
 * reading or one whose window has since reset is reported as unknown, never as
 * the old number.
 */

export type QuotaWindowKind = 'five_hour' | 'weekly' | 'monthly';

export interface QuotaReading {
  subscriptionId: string;
  window: QuotaWindowKind;
  /** Share of the window's limit left when read, 0..1. */
  remainingFraction: number;
  windowStartUtc: UtcInstant;
  resetAtUtc: UtcInstant;
  observedAtUtc: UtcInstant;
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

/** A reading older than this no longer describes the window. */
export const QUOTA_STALE_AFTER_MS: Record<QuotaWindowKind, number> = {
  five_hour: 30 * 60_000,
  weekly: 24 * 3_600_000,
  monthly: 3 * 24 * 3_600_000,
};

export function assessQuota(reading: QuotaReading, nowUtc: UtcInstant | number | Date): QuotaAssessment {
  const now = toEpochMs(nowUtc);
  const start = Date.parse(reading.windowStartUtc);
  const reset = Date.parse(reading.resetAtUtc);
  const observed = Date.parse(reading.observedAtUtc);
  const rem = reading.remainingFraction;
  const base = { reading, resetAtUtc: reading.resetAtUtc, runsOutAtUtc: null };
  const unknown = (unknownReason: QuotaUnknownReason): QuotaAssessment => ({ ...base, state: 'unknown', remainingFraction: null, unknownReason });

  if (![start, reset, observed, rem].every(Number.isFinite) || start >= reset || rem < 0 || rem > 1 || observed < start || observed > reset) {
    return unknown('invalid');
  }
  if (now >= reset) return unknown('reset_since_reading');
  if (now - observed > QUOTA_STALE_AFTER_MS[reading.window]) return unknown('stale');
  if (rem <= 0) return { ...base, state: 'exhausted', remainingFraction: 0, unknownReason: null };

  // Pace: the share used so far in this window, spread over the time it took.
  const used = 1 - rem;
  const elapsed = observed - start;
  if (used > 0 && elapsed > 0) {
    const runsOut = observed + (rem * elapsed) / used;
    if (runsOut < reset) return { ...base, state: 'runs_out', remainingFraction: rem, runsOutAtUtc: new Date(Math.round(runsOut)).toISOString(), unknownReason: null };
  }
  return { ...base, state: 'ok', remainingFraction: rem, unknownReason: null };
}

const URGENCY: Record<QuotaState, number> = { exhausted: 0, runs_out: 1, ok: 2, unknown: 3 };

/** Most urgent first: used up, then running out, then by share left; unknown last. */
export function compareQuotaUrgency(a: QuotaAssessment, b: QuotaAssessment): number {
  return URGENCY[a.state] - URGENCY[b.state] || (a.remainingFraction ?? 1) - (b.remainingFraction ?? 1);
}

/** Below this share left, a weekly / monthly limit is worth a heads-up. */
export const QUOTA_LOW_FRACTION = 0.2;

/**
 * 0 none · 1 low · 2 runs out before the reset · 3 used up. Five-hour windows
 * never alert: they refill within hours, so a notification would mostly be noise.
 */
export type QuotaAlertLevel = 0 | 1 | 2 | 3;

export function quotaAlertLevel(a: QuotaAssessment): QuotaAlertLevel {
  if (a.reading.window === 'five_hour') return 0;
  if (a.state === 'exhausted') return 3;
  if (a.state === 'runs_out') return 2;
  if (a.state === 'ok' && a.remainingFraction !== null && a.remainingFraction < QUOTA_LOW_FRACTION) return 1;
  return 0;
}

/** One key per subscription window period: alerts may escalate within a period but never repeat. */
export const quotaPeriodKey = (r: QuotaReading): string => `${r.subscriptionId}:${r.window}:${r.resetAtUtc}`;
