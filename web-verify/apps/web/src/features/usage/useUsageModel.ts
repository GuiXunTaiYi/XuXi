import { summarizeUsage, type UsageAllocationItem } from '@subpulse/core';
import { useMemo } from 'react';
import { useLiveSubscriptions } from '../../lib/selectors';
import { useStore } from '../../lib/store';
import { buildScenario } from '../../lib/usageScenarios';

/** Current mock scenario with the user's claims applied, plus its summary. */
export function useUsageModel() {
  const { data, nowMs, today } = useStore();
  const live = useLiveSubscriptions();
  const scenarioId = data.usage.scenarioId;
  const assignments = data.usage.assignments[scenarioId];
  // Fixture timestamps only need minute precision.
  const minute = Math.floor(nowMs / 60_000);

  return useMemo(() => {
    const scenario = buildScenario(scenarioId, minute * 60_000);
    const liveIds = new Set(live.map((s) => s.id));
    const items: UsageAllocationItem[] = scenario.items.map((it) => {
      const claimed = assignments?.[it.id];
      const assigned = claimed ?? it.assignedSubscriptionId ?? null;
      // Usage pointing at a deleted subscription goes back to "待认领" rather than vanishing.
      return { ...it, assignedSubscriptionId: assigned && liveIds.has(assigned) ? assigned : null };
    });
    const summarize = (list: UsageAllocationItem[]) =>
      summarizeUsage({
        items: list,
        sources: scenario.sources,
        subscriptions: live,
        terms: data.terms,
        fxRates: data.fxRates,
        windowStartUtc: scenario.windowStartUtc,
        windowEndUtc: scenario.windowEndUtc,
        todayLocalDate: today,
      });
    return { scenario, items, summary: summarize(items), summarize };
  }, [scenarioId, minute, assignments, live, data.terms, data.fxRates, today]);
}

export interface UnassignedGroup {
  key: string;
  provider: string;
  accountRef: string;
  servedModel: string;
  deviceLabels: string[];
  items: UsageAllocationItem[];
  costMicroUsd: number;
  unpriced: number;
}

/** Unassigned items grouped by provider + account + model, which is the unit a user claims. */
export function groupUnassigned(items: readonly UsageAllocationItem[]): UnassignedGroup[] {
  const map = new Map<string, UnassignedGroup>();
  for (const it of items) {
    if (it.assignedSubscriptionId) continue;
    const key = `${it.provider}|${it.accountRef}|${it.servedModel}`;
    const g = map.get(key) ?? { key, provider: it.provider, accountRef: it.accountRef, servedModel: it.servedModel, deviceLabels: it.deviceLabels, items: [], costMicroUsd: 0, unpriced: 0 };
    g.items.push(it);
    if (it.pricingStatus !== 'unpriced' && typeof it.estimatedCostMicroUsd === 'number') g.costMicroUsd += it.estimatedCostMicroUsd;
    else g.unpriced += 1;
    map.set(key, g);
  }
  return [...map.values()];
}
