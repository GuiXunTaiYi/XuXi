import { approxCycleDays } from './cycle';
import { convertMinor, selectRate } from './money';
import { termAt } from './terms';
import { toEpochMs } from './timezone';
import type {
  CoverageStatus,
  FxRate,
  LocalDate,
  SourceCoverage,
  Subscription,
  SubscriptionTerm,
  TokenCount,
  UsageAllocationItem,
} from './types';

/**
 * V2 usage dashboard math (mock-driven in V1). Principles:
 * - Missing data is never zero: stalled/gapped sources lower the coverage ratio,
 *   unpriced items keep `null` cost and are counted separately.
 * - No "cancel" verdict unless coverage is sufficient and everything is priced.
 */

export const USAGE_WINDOW_DAYS = 28;
export const MIN_COVERAGE_FOR_VERDICT = 0.9;
const MICRO_PER_USD_MINOR = 10_000; // 1 cent = 10,000 micro-USD

export function toTokenBigInt(value: TokenCount): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`Invalid token count: ${value}`);
    return BigInt(value);
  }
  if (!/^\d+$/.test(value)) throw new RangeError(`Invalid token count: ${value}`);
  return BigInt(value);
}

/**
 * Billable token volume: input (uncached) + cache read + cache write + output.
 * Reasoning tokens are reported as a subset of output by most providers, so they
 * are shown as detail and not added again.
 */
export function itemTokenTotal(item: UsageAllocationItem): bigint {
  return (
    toTokenBigInt(item.inputUncached) +
    toTokenBigInt(item.cacheRead) +
    toTokenBigInt(item.cacheWrite) +
    toTokenBigInt(item.outputTokens)
  );
}

/** `1234567n` → `'1.23M'`. Exact integer math, safe for values beyond 2^53. */
export function formatTokenCount(value: bigint): string {
  const units: Array<[bigint, string]> = [
    [1_000_000_000_000n, 'T'],
    [1_000_000_000n, 'B'],
    [1_000_000n, 'M'],
    [1_000n, 'K'],
  ];
  for (const [size, suffix] of units) {
    if (value >= size) {
      const hundredths = (value * 100n + size / 2n) / size;
      const whole = hundredths / 100n;
      const frac = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/, '');
      return `${whole}${frac ? `.${frac}` : ''}${suffix}`;
    }
  }
  return value.toString();
}

export function isCostKnown(item: UsageAllocationItem): boolean {
  return item.pricingStatus !== 'unpriced' && typeof item.estimatedCostMicroUsd === 'number';
}

/** Share of the window actually observed, averaged over sources (0..1). */
export function coverageRatio(sources: readonly SourceCoverage[], windowStartUtc: string, windowEndUtc: string): number {
  const ws = toEpochMs(windowStartUtc);
  const we = toEpochMs(windowEndUtc);
  if (sources.length === 0 || we <= ws) return 0;
  let sum = 0;
  for (const s of sources) {
    const start = Math.max(ws, toEpochMs(s.coverageStartUtc));
    const end = Math.min(we, toEpochMs(s.coverageEndUtc));
    sum += Math.max(0, end - start) / (we - ws);
  }
  return sum / sources.length;
}

export const DEGRADED_COVERAGE: readonly CoverageStatus[] = ['sync_stalled', 'known_gap'];

export interface SubscriptionUsageSummary {
  subscriptionId: string;
  name: string;
  itemCount: number;
  tokens: bigint;
  /** Sum of items with a known cost. */
  observedCostMicroUsd: number;
  unpricedItemCount: number;
  /** Subscription fee pro-rated to the usage window, in micro-USD. null if no USD rate. */
  periodFeeMicroUsd: number | null;
  /** observed / fee. null when the fee cannot be expressed in USD. */
  valueRatio: number | null;
  /** True only when coverage is sufficient and nothing is unpriced. */
  verdictAllowed: boolean;
  verdictBlockers: string[];
}

export interface UsageSummary {
  windowDays: number;
  coverage: number;
  degradedSources: SourceCoverage[];
  statusCounts: Record<CoverageStatus, number>;
  totalTokens: bigint;
  observedCostMicroUsd: number;
  unpricedItemCount: number;
  unassignedItems: UsageAllocationItem[];
  unassignedCostMicroUsd: number;
  perSubscription: SubscriptionUsageSummary[];
}

/** Subscription fee for `days`, in micro-USD (approximate: cycles are pro-rated). */
export function proratedFeeMicroUsd(
  term: Pick<SubscriptionTerm, 'amountMinor' | 'currency' | 'cycleUnit' | 'cycleInterval'>,
  days: number,
  fxRates: readonly FxRate[],
  asOf?: LocalDate,
): number | null {
  let usdMinor: number;
  if (term.currency === 'USD') usdMinor = term.amountMinor;
  else {
    const rate = selectRate(fxRates, term.currency, 'USD', asOf);
    if (!rate) return null;
    usdMinor = convertMinor(term.amountMinor, term.currency, 'USD', rate.rateDecimalStr);
  }
  return Math.round((usdMinor * MICRO_PER_USD_MINOR * days) / approxCycleDays(term.cycleUnit, term.cycleInterval));
}

export function summarizeUsage(input: {
  items: readonly UsageAllocationItem[];
  sources: readonly SourceCoverage[];
  subscriptions: readonly Subscription[];
  terms: readonly SubscriptionTerm[];
  fxRates: readonly FxRate[];
  windowStartUtc: string;
  windowEndUtc: string;
  todayLocalDate: LocalDate;
  windowDays?: number;
}): UsageSummary {
  const windowDays = input.windowDays ?? USAGE_WINDOW_DAYS;
  const coverage = coverageRatio(input.sources, input.windowStartUtc, input.windowEndUtc);
  const statusCounts: Record<CoverageStatus, number> = {
    healthy: 0,
    sync_stalled: 0,
    known_gap: 0,
    observed_zero: 0,
    unassigned_usage: 0,
    unpriced_usage: 0,
  };
  for (const s of input.sources) statusCounts[s.status] += 1;
  const degradedSources = input.sources.filter((s) => DEGRADED_COVERAGE.includes(s.status));

  let totalTokens = 0n;
  let observed = 0;
  let unpriced = 0;
  let unassignedCost = 0;
  const unassignedItems: UsageAllocationItem[] = [];
  for (const it of input.items) {
    totalTokens += itemTokenTotal(it);
    if (isCostKnown(it)) observed += it.estimatedCostMicroUsd as number;
    else unpriced += 1;
    if (!it.assignedSubscriptionId) {
      unassignedItems.push(it);
      if (isCostKnown(it)) unassignedCost += it.estimatedCostMicroUsd as number;
    }
  }

  const perSubscription: SubscriptionUsageSummary[] = input.subscriptions
    .filter((s) => !s.deletedAtUtc)
    .map((sub) => {
      const own = input.items.filter((i) => i.assignedSubscriptionId === sub.id);
      const cost = own.reduce((acc, i) => acc + (isCostKnown(i) ? (i.estimatedCostMicroUsd as number) : 0), 0);
      const unpricedCount = own.filter((i) => !isCostKnown(i)).length;
      const term = termAt(sub.id, input.terms, input.todayLocalDate);
      const fee = term ? proratedFeeMicroUsd(term, windowDays, input.fxRates, input.todayLocalDate) : null;
      const blockers: string[] = [];
      if (coverage < MIN_COVERAGE_FOR_VERDICT) blockers.push(`覆盖率 ${Math.round(coverage * 100)}% 低于 ${MIN_COVERAGE_FOR_VERDICT * 100}%`);
      if (degradedSources.length > 0) blockers.push(`${degradedSources.length} 个数据源同步停滞或有缺口`);
      if (unpricedCount > 0) blockers.push(`${unpricedCount} 项用量未计价`);
      if (unassignedItems.length > 0) blockers.push('存在待认领用量，可能属于该订阅');
      if (fee === null) blockers.push('缺少折算到 USD 的汇率');
      return {
        subscriptionId: sub.id,
        name: sub.name,
        itemCount: own.length,
        tokens: own.reduce((acc, i) => acc + itemTokenTotal(i), 0n),
        observedCostMicroUsd: cost,
        unpricedItemCount: unpricedCount,
        periodFeeMicroUsd: fee,
        valueRatio: fee && fee > 0 ? cost / fee : null,
        verdictAllowed: blockers.length === 0,
        verdictBlockers: blockers,
      };
    });

  return {
    windowDays,
    coverage,
    degradedSources,
    statusCounts,
    totalTokens,
    observedCostMicroUsd: observed,
    unpricedItemCount: unpriced,
    unassignedItems,
    unassignedCostMicroUsd: unassignedCost,
    perSubscription,
  };
}

/** Per-period (e.g. weekly) known cost for one subscription, in fixture order. */
export function costByPeriod(items: readonly UsageAllocationItem[], subscriptionId: string, periodLabels: readonly string[]) {
  return periodLabels.map((label) => {
    const own = items.filter((i) => i.assignedSubscriptionId === subscriptionId && i.periodLabel === label);
    return {
      periodLabel: label,
      costMicroUsd: own.reduce((acc, i) => acc + (isCostKnown(i) ? (i.estimatedCostMicroUsd as number) : 0), 0),
      unpricedCount: own.filter((i) => !isCostKnown(i)).length,
    };
  });
}

/** Pure: assign an unassigned usage item to a subscription. */
export function assignUsageItem(items: readonly UsageAllocationItem[], itemId: string, subscriptionId: string | null): UsageAllocationItem[] {
  return items.map((i) => (i.id === itemId ? { ...i, assignedSubscriptionId: subscriptionId } : i));
}

export function formatMicroUsd(micro: number): string {
  const usd = micro / 1_000_000;
  return `$${usd.toFixed(usd >= 100 ? 0 : 2)}`;
}
