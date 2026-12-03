/**
 * SubPulse domain contracts (SPEC.md §2). These are the cross-client source of truth.
 * Pure types only — no runtime code lives here.
 */

/** Calendar date without time or zone, `YYYY-MM-DD`. */
export type LocalDate = string;
/** ISO-8601 UTC instant, e.g. `2026-11-14T18:30:00.000Z`. */
export type UtcInstant = string;

export type SubscriptionCategory = 'chat' | 'coding' | 'api_credit' | 'infra' | 'other';
export type SubscriptionStatus = 'active' | 'paused' | 'canceled';
export type CycleUnit = 'day' | 'week' | 'month' | 'year';
/** Short months clamp to month end; the next cycle returns to `anchorDay`. */
export type MonthEndPolicy = 'clamp_to_month_end';
export type DecisionState = 'undecided' | 'keep' | 'cancel_planned' | 'cancel_confirmed';

export interface SubscriptionTerm {
  id: string;
  subscriptionId: string;
  effectiveFromLocalDate: LocalDate;
  /** Minor currency units (cent / fen). Non-negative safe integer. */
  amountMinor: number;
  /** ISO 4217 code. */
  currency: string;
  cycleUnit: CycleUnit;
  /** Positive integer: 1 = every unit, 3 = every 3 units. */
  cycleInterval: number;
}

export interface Subscription {
  id: string;
  name: string;
  category: SubscriptionCategory;
  status: SubscriptionStatus;
  /** IANA zone the provider bills in. */
  billingZone: string;
  /** 1..31, day-of-month anchor for month/year cycles. */
  anchorDay: number;
  monthEndPolicy: MonthEndPolicy;
  nextRenewalLocalDate: LocalDate;
  /** Only set when the exact charge instant is known; never a guessed midnight. */
  renewalAtUtc?: UtcInstant | null;
  cancelByLocalDate?: LocalDate | null;
  cancelActionUrl?: string | null;
  decisionState: DecisionState;
  autoRenew: boolean;
  /** Days before the target date to remind, e.g. [3, 1]. */
  remindOffsetsDays: number[];
  notes: string;
  createdAtUtc: UtcInstant;
  updatedAtUtc: UtcInstant;
  /** Soft delete marker. */
  deletedAtUtc?: UtcInstant | null;
}

export interface FxRate {
  baseCurrency: string;
  quoteCurrency: string;
  /** Decimal string such as `'7.25'` — never a float. 1 base = rate quote. */
  rateDecimalStr: string;
  effectiveDate: LocalDate;
  source: 'manual';
}

export type ReminderStatus = 'pending' | 'scheduled' | 'degraded' | 'failed' | 'canceled';
export type ReminderTargetKind = 'cancel_by' | 'renewal';
export type ReminderBackend = 'native_reminder' | 'calendar_fallback' | 'in_app_queue';

export interface ReminderSchedule {
  /**
   * `${subscriptionId}:${billingOccurrence}:${offsetDays}`. When a cancel-by and a renewal
   * target share the same date and offset, only the cancel-by reminder is kept (see reminders.ts).
   */
  id: string;
  subscriptionId: string;
  billingOccurrence: LocalDate;
  targetKind: ReminderTargetKind;
  offsetDays: number;
  desiredRevision: number;
  fireAtUtc: UtcInstant;
  backend: ReminderBackend;
  systemId?: string | null;
  status: ReminderStatus;
  lastError?: string | null;
}

export interface MoneyAmount {
  currency: string;
  amountMinor: number;
}

export interface WidgetSnapshot {
  snapshotRev: number;
  asOfUtc: UtcInstant;
  displayZone: string;
  nextDueLocalDate?: LocalDate | null;
  nextDueName?: string | null;
  upcoming30dTotals: MoneyAmount[];
  convertedTotal?: { currency: string; amountMinor: number; complete: boolean } | null;
  pendingDecisionsCount: number;
  stale: boolean;
  /** Optional detail for richer widget layouts (absolute dates only). */
  upcomingCharges?: WidgetCharge[];
  /** Most urgent item in the decision queue, if any. */
  nextDecision?: WidgetDecision | null;
  /** Per subscription, converted 30-day totals over the FULL projection (not just `upcomingCharges`). */
  composition?: Array<{ name: string; convertedMinor: number }>;
  /** Currencies in the 30-day totals with no rate into the display currency. */
  missingCurrencies?: string[];
  /** Plan limits left, most urgent first (absent = no quota data at all). */
  quotas?: WidgetQuota[];
}

export interface WidgetQuota {
  name: string;
  window: 'five_hour' | 'weekly' | 'monthly';
  /** Null when the reading is unknown (stale, or the window reset since). */
  remainingFraction: number | null;
  state: 'ok' | 'runs_out' | 'exhausted' | 'unknown';
  resetAtUtc: UtcInstant;
  runsOutAtUtc: UtcInstant | null;
}

export interface WidgetCharge {
  localDate: LocalDate;
  name: string;
  amountMinor: number;
  currency: string;
  /** In the snapshot's display currency; null when no FX rate (never 0). */
  convertedMinor: number | null;
}

export interface WidgetDecision {
  name: string;
  /** cancel-by date when known, else the renewal date. */
  targetLocalDate: LocalDate;
  kind: 'cancel_by' | 'renewal';
  /** Days from the snapshot's display-zone day; negative when overdue. */
  daysLeft: number;
}

/* ---------- V2 usage (mock-driven in V1) ---------- */

export type CoverageStatus =
  | 'healthy'
  | 'sync_stalled'
  | 'known_gap'
  | 'observed_zero'
  | 'unassigned_usage'
  | 'unpriced_usage';

export interface SourceCoverage {
  sourceId: string;
  deviceLabel: string;
  lastSuccessAtUtc: UtcInstant;
  coverageStartUtc: UtcInstant;
  coverageEndUtc: UtcInstant;
  status: CoverageStatus;
  statusDetail: string;
}

/**
 * Token counts may exceed Number.MAX_SAFE_INTEGER once aggregated, so the wire
 * format also accepts base-10 strings. Use `toTokenBigInt` to read them.
 */
export type TokenCount = number | string;

export interface UsageAllocationItem {
  id: string;
  provider: string;
  /** Pseudonymous account handle — never a plaintext email. */
  accountRef: string;
  deviceLabels: string[];
  servedModel: string;
  inputUncached: TokenCount;
  cacheRead: TokenCount;
  cacheWrite: TokenCount;
  outputTokens: TokenCount;
  reasoningTokens: TokenCount;
  /** null = unpriced. Never default to 0. */
  estimatedCostMicroUsd?: number | null;
  pricingStatus: 'priced' | 'unpriced' | 'upstream_reported';
  /** null = unassigned ("待认领"). */
  assignedSubscriptionId?: string | null;
  periodLabel: string;
}

/* ---------- Recorded payments ---------- */

/** A charge the user confirmed actually happened (`payment_events`). */
export interface PaymentEvent {
  id: string;
  subscriptionId: string;
  /** Date shown on the statement. */
  paidLocalDate: LocalDate;
  /** What was actually charged — may differ from the term (card currency, tax, proration). */
  amountMinor: number;
  currency: string;
  /** The renewal this payment settles, when known. */
  billingOccurrence?: LocalDate | null;
  note: string;
  createdAtUtc: UtcInstant;
}

/* ---------- Backup ---------- */

export interface BackupBundle {
  schemaVersion: 1;
  exportedAtUtc: UtcInstant;
  displayCurrency: string;
  displayZone: string;
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  fxRates: FxRate[];
  /** Added in a later release; absent in older backups. */
  payments?: PaymentEvent[];
}
