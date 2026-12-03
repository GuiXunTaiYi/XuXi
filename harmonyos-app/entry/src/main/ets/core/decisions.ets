import { compareLocalDate, diffDays } from './localDate';
import { DecisionState, LocalDate, Subscription } from './types';

export interface DecisionQueueEntry {
  subscriptionId: string;
  name: string;
  decisionState: DecisionState;
  /** False → UI must show "截止日未知"; we never guess a deadline. */
  cancelByKnown: boolean;
  cancelByLocalDate: LocalDate | null;
  /** Negative when the deadline has passed. */
  daysUntilCancelBy: number | null;
  nextRenewalLocalDate: LocalDate;
  daysUntilRenewal: number;
  cancelActionUrl: string | null;
  autoRenew: boolean;
  /** Still needs the user to act (undecided, or planned-but-not-yet-cancelled). */
  needsAction: boolean;
}

export const ACTIONABLE_DECISIONS: DecisionState[] = ['undecided', 'cancel_planned'];

/** Whether a subscription belongs in the decision queue at all. */
export function isDecisionCandidate(sub: Subscription): boolean {
  return sub.status === 'active' && !sub.deletedAtUtc;
}

/**
 * Decision queue (SPEC §3.4):
 * 1. Items with a known `cancelByLocalDate`, soonest deadline first (overdue first of all).
 * 2. Then items with unknown deadline, by `nextRenewalLocalDate`.
 * Ties break on renewal date, then name, then id for determinism.
 * Non-active and deleted subscriptions are excluded; decided items do not need action.
 */
export function buildDecisionQueue(subscriptions: Subscription[], todayLocalDate: LocalDate): DecisionQueueEntry[] {
  const entries = subscriptions.filter(isDecisionCandidate).map((s): DecisionQueueEntry => {
    const cancelBy = s.cancelByLocalDate ?? null;
    return {
      subscriptionId: s.id,
      name: s.name,
      decisionState: s.decisionState,
      cancelByKnown: cancelBy !== null,
      cancelByLocalDate: cancelBy,
      daysUntilCancelBy: cancelBy ? diffDays(todayLocalDate, cancelBy) : null,
      nextRenewalLocalDate: s.nextRenewalLocalDate,
      daysUntilRenewal: diffDays(todayLocalDate, s.nextRenewalLocalDate),
      cancelActionUrl: s.cancelActionUrl ?? null,
      autoRenew: s.autoRenew,
      needsAction: ACTIONABLE_DECISIONS.includes(s.decisionState),
    };
  });

  return entries.sort((a, b) => {
    if (a.cancelByKnown !== b.cancelByKnown) return a.cancelByKnown ? -1 : 1;
    if (a.cancelByLocalDate && b.cancelByLocalDate) {
      const c = compareLocalDate(a.cancelByLocalDate, b.cancelByLocalDate);
      if (c !== 0) return c;
    }
    return (
      compareLocalDate(a.nextRenewalLocalDate, b.nextRenewalLocalDate) ||
      a.name.localeCompare(b.name) ||
      (a.subscriptionId < b.subscriptionId ? -1 : a.subscriptionId > b.subscriptionId ? 1 : 0)
    );
  });
}

export function countPendingDecisions(queue: DecisionQueueEntry[]): number {
  return queue.filter((e) => e.needsAction).length;
}

export function todayDecisionGroup(queue: DecisionQueueEntry[], pending: boolean): DecisionQueueEntry[] {
  return queue.filter((entry) => (entry.decisionState === 'undecided') === pending);
}

export function foldedDecisionsLabel(decided: DecisionQueueEntry[]): string {
  if (decided.length === 0) return '';
  const more = decided.length > 1 ? ' 等' : '';
  return `显示已决定的 ${decided.length} 项（${decided[0].name}${more}）`;
}
