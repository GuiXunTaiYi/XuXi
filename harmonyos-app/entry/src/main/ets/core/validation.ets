import { isValidLocalDate } from './localDate';
import {
  CycleUnit,
  DecisionState,
  FxRate,
  Subscription,
  SubscriptionCategory,
  SubscriptionStatus,
  SubscriptionTerm,
} from './types';

export const CATEGORIES: SubscriptionCategory[] = ['chat', 'coding', 'api_credit', 'infra', 'other'];
export const STATUSES: SubscriptionStatus[] = ['active', 'paused', 'canceled'];
export const CYCLE_UNITS: CycleUnit[] = ['day', 'week', 'month', 'year'];
export const DECISION_STATES: DecisionState[] = ['undecided', 'keep', 'cancel_planned', 'cancel_confirmed'];

/** Record ids: printable, no whitespace or control characters (they end up in exports and .ics UIDs). */
export function isSafeId(value: string): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value);
}

/**
 * A link that carries credentials: `user:pass@host`, or a query parameter named like
 * a token / key / secret. Such links are never stored from a form and never exported.
 */
export function isCredentialUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i.test(value.trim()) || /[?&#](?:access_?token|id_?token|token|api_?key|apikey|key|secret|client_secret|password|passwd|pwd|auth|authorization|sig|signature|session|sessionid)=/i.test(value);
}

export function isSafeHttpUrl(value: string): boolean {
  if (typeof value !== 'string') return false;
  return /^https?:\/\/[^\s]+$/i.test(value.trim());
}

/** Editor dates only. Imported and stored subscriptions have no separate start date. */
export function subscriptionDateIssue(renewal: string, deadline: string, startDate?: string): string {
  if (!isValidLocalDate(renewal)) return '请输入有效的下次续费日（YYYY-MM-DD）';
  if (startDate !== undefined) {
    if (!isValidLocalDate(startDate)) return '请选择有效的开始日期';
    if (renewal <= startDate) return '下次续费日必须晚于开始日期';
  }
  if (deadline) {
    if (!isValidLocalDate(deadline)) return '请输入有效的最后可取消日（YYYY-MM-DD）';
    if (startDate !== undefined && deadline < startDate) return '最后可取消日不能早于开始日期';
    if (deadline > renewal) return '最后可取消日不能晚于下次续费日';
  }
  return '';
}

export function pickSubscription(v: Subscription): Subscription {
  return {
    id: v.id,
    name: v.name.trim(),
    category: v.category,
    status: v.status,
    billingZone: v.billingZone,
    anchorDay: v.anchorDay,
    monthEndPolicy: v.monthEndPolicy,
    nextRenewalLocalDate: v.nextRenewalLocalDate,
    renewalAtUtc: v.renewalAtUtc ?? null,
    cancelByLocalDate: v.cancelByLocalDate ?? null,
    cancelActionUrl: v.cancelActionUrl ? v.cancelActionUrl.trim() : null,
    decisionState: v.decisionState,
    autoRenew: v.autoRenew,
    remindOffsetsDays: v.remindOffsetsDays.slice(),
    notes: v.notes,
    createdAtUtc: v.createdAtUtc,
    updatedAtUtc: v.updatedAtUtc,
    deletedAtUtc: v.deletedAtUtc ?? null,
  };
}

export function pickTerm(v: SubscriptionTerm): SubscriptionTerm {
  return {
    id: v.id,
    subscriptionId: v.subscriptionId,
    effectiveFromLocalDate: v.effectiveFromLocalDate,
    amountMinor: v.amountMinor,
    currency: v.currency,
    cycleUnit: v.cycleUnit,
    cycleInterval: v.cycleInterval,
  };
}

export function pickFxRate(v: FxRate): FxRate {
  return {
    baseCurrency: v.baseCurrency,
    quoteCurrency: v.quoteCurrency,
    rateDecimalStr: v.rateDecimalStr.trim(),
    effectiveDate: v.effectiveDate,
    source: 'manual',
  };
}
