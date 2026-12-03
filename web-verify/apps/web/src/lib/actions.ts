import { chargeKey, type DecisionState, type FxRate, type LocalDate, type PaymentEvent, type Subscription, type SubscriptionStatus, type SubscriptionTerm } from '@subpulse/core';
import { useMemo } from 'react';
import { useStore } from './store';
import type { UsageScenarioId } from './state';

export const fxKey = (r: Pick<FxRate, 'baseCurrency' | 'quoteCurrency' | 'effectiveDate'>) => `${r.baseCurrency}>${r.quoteCurrency}@${r.effectiveDate}`;

/** All writes go through here → store.mutate → Repository. */
export function useActions() {
  const { updateData, toast } = useStore();
  return useMemo(() => {
    const now = () => new Date().toISOString();
    const patchSub = (id: string, patch: Partial<Subscription>) =>
      updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((s) => (s.id === id ? { ...s, ...patch, updatedAtUtc: now() } : s)) }));

    return {
      setDecision(id: string, decisionState: DecisionState) {
        // cancel_confirmed stops projections/reminders via isBillable; autoRenew is left as entered.
        patchSub(id, { decisionState });
      },
      setStatus(id: string, status: SubscriptionStatus) {
        patchSub(id, { status });
      },
      /** Create or replace a subscription; `newTerms` are appended (price versions are immutable history). */
      saveSubscription(sub: Subscription, newTerms: SubscriptionTerm[]) {
        updateData((d) => {
          const exists = d.subscriptions.some((s) => s.id === sub.id);
          const subscriptions = exists ? d.subscriptions.map((s) => (s.id === sub.id ? sub : s)) : [...d.subscriptions, sub];
          // Same-day term replaces the previous one for that day instead of stacking duplicates.
          const terms = d.terms.filter((t) => !newTerms.some((n) => n.subscriptionId === t.subscriptionId && n.effectiveFromLocalDate === t.effectiveFromLocalDate));
          return { ...d, subscriptions, terms: [...terms, ...newTerms] };
        });
      },
      deleteTerm(termId: string) {
        updateData((d) => ({ ...d, terms: d.terms.filter((t) => t.id !== termId) }));
      },
      softDelete(id: string) {
        patchSub(id, { deletedAtUtc: now() });
        toast('已删除订阅');
      },
      restore(id: string) {
        patchSub(id, { deletedAtUtc: null });
      },
      upsertFx(rate: FxRate, previousKey?: string) {
        updateData((d) => {
          const key = fxKey(rate);
          const rest = d.fxRates.filter((r) => fxKey(r) !== key && fxKey(r) !== previousKey);
          return { ...d, fxRates: [...rest, rate] };
        });
      },
      deleteFx(key: string) {
        updateData((d) => ({ ...d, fxRates: d.fxRates.filter((r) => fxKey(r) !== key) }));
      },
      recordPayment(payment: PaymentEvent) {
        updateData((d) => ({ ...d, payments: [...d.payments.filter((p) => p.id !== payment.id), payment] }));
      },
      deletePayment(id: string) {
        updateData((d) => ({ ...d, payments: d.payments.filter((p) => p.id !== id) }));
      },
      /** "Not charged" for a renewal that passed — stops asking about it. */
      dismissCharge(subscriptionId: string, occurrence: LocalDate) {
        const key = chargeKey(subscriptionId, occurrence);
        updateData((d) => (d.dismissedCharges.includes(key) ? d : { ...d, dismissedCharges: [...d.dismissedCharges, key] }));
      },
      setScenario(id: UsageScenarioId) {
        updateData((d) => ({ ...d, usage: { ...d.usage, scenarioId: id } }));
      },
      assignUsage(scenario: UsageScenarioId, itemIds: string[], subscriptionId: string) {
        updateData((d) => {
          const current = { ...(d.usage.assignments[scenario] ?? {}) };
          for (const id of itemIds) current[id] = subscriptionId;
          return { ...d, usage: { ...d.usage, assignments: { ...d.usage.assignments, [scenario]: current } } };
        });
      },
      resetUsage(scenario: UsageScenarioId) {
        updateData((d) => ({ ...d, usage: { ...d.usage, assignments: { ...d.usage.assignments, [scenario]: {} } } }));
      },
    };
  }, [updateData, toast]);
}
