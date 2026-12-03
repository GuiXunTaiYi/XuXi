import { isValidLocalDate } from './localDate';
import { isValidAmountMinor, isValidCurrencyCode, isValidRateString } from './money';
import { isValidTimeZone } from './timezone';
import type {
  CycleUnit,
  DecisionState,
  FxRate,
  Subscription,
  SubscriptionCategory,
  SubscriptionStatus,
  SubscriptionTerm,
} from './types';

export interface ValidationIssue {
  path: string;
  message: string;
}

export const CATEGORIES: readonly SubscriptionCategory[] = ['chat', 'coding', 'api_credit', 'infra', 'other'];
export const STATUSES: readonly SubscriptionStatus[] = ['active', 'paused', 'canceled'];
export const CYCLE_UNITS: readonly CycleUnit[] = ['day', 'week', 'month', 'year'];
export const DECISION_STATES: readonly DecisionState[] = ['undecided', 'keep', 'cancel_planned', 'cancel_confirmed'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNullableStr = (v: unknown) => v === undefined || v === null || typeof v === 'string';
const isUtc = (v: unknown) => isStr(v) && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
const isNullableUtc = (v: unknown) => v === undefined || v === null || isUtc(v);

/** Record ids: printable, no whitespace or control characters (they end up in exports and .ics UIDs). */
export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value);
}

/**
 * A link that carries credentials: `user:pass@host`, or a query parameter named like
 * a token / key / secret. Such links are never stored from a form and never exported.
 */
export function isCredentialUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i.test(value.trim()) || /[?&#](?:access_?token|id_?token|token|api_?key|apikey|key|secret|client_secret|password|passwd|pwd|auth|authorization|sig|signature|session|sessionid)=/i.test(value);
}

export function isSafeHttpUrl(value: unknown): boolean {
  if (!isStr(value)) return false;
  return /^https?:\/\/[^\s]+$/i.test(value.trim());
}

export function validateSubscription(value: unknown, path = 'subscription'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (field: string, message: string) => issues.push({ path: `${path}.${field}`, message });
  if (!isObj(value)) return [{ path, message: '不是对象' }];
  const v = value;
  if (!isSafeId(v.id)) add('id', 'id 无效');
  if (!isStr(v.name) || v.name.trim().length === 0) add('name', '名称不能为空');
  else if (v.name.length > 80) add('name', '名称不超过 80 个字符');
  if (!CATEGORIES.includes(v.category as SubscriptionCategory)) add('category', '分类无效');
  if (!STATUSES.includes(v.status as SubscriptionStatus)) add('status', '状态无效');
  if (!isValidTimeZone(v.billingZone)) add('billingZone', '账单时区不是有效的 IANA 时区');
  if (!Number.isInteger(v.anchorDay) || (v.anchorDay as number) < 1 || (v.anchorDay as number) > 31) add('anchorDay', '锚定日需为 1–31');
  if (v.monthEndPolicy !== 'clamp_to_month_end') add('monthEndPolicy', '月末策略无效');
  if (!isValidLocalDate(v.nextRenewalLocalDate)) add('nextRenewalLocalDate', '下次续费日期无效');
  if (!isNullableUtc(v.renewalAtUtc)) add('renewalAtUtc', '精确扣款时刻格式无效');
  if (!(v.cancelByLocalDate === undefined || v.cancelByLocalDate === null || isValidLocalDate(v.cancelByLocalDate))) add('cancelByLocalDate', '取消截止日期无效');
  if (!(v.cancelActionUrl === undefined || v.cancelActionUrl === null || v.cancelActionUrl === '' || isSafeHttpUrl(v.cancelActionUrl))) add('cancelActionUrl', '退订链接需为 http(s) 地址');
  if (!DECISION_STATES.includes(v.decisionState as DecisionState)) add('decisionState', '决策状态无效');
  if (typeof v.autoRenew !== 'boolean') add('autoRenew', '自动续费需为布尔值');
  if (!Array.isArray(v.remindOffsetsDays) || !v.remindOffsetsDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 60)) add('remindOffsetsDays', '提醒天数需为 0–60 的整数');
  if (!isStr(v.notes)) add('notes', '备注需为字符串');
  if (!isUtc(v.createdAtUtc)) add('createdAtUtc', '创建时间无效');
  if (!isUtc(v.updatedAtUtc)) add('updatedAtUtc', '更新时间无效');
  if (!isNullableUtc(v.deletedAtUtc)) add('deletedAtUtc', '删除时间无效');
  return issues;
}

export function validateTerm(value: unknown, path = 'term'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (field: string, message: string) => issues.push({ path: `${path}.${field}`, message });
  if (!isObj(value)) return [{ path, message: '不是对象' }];
  const v = value;
  if (!isSafeId(v.id)) add('id', 'id 无效');
  if (!isSafeId(v.subscriptionId)) add('subscriptionId', 'subscriptionId 无效');
  if (!isValidLocalDate(v.effectiveFromLocalDate)) add('effectiveFromLocalDate', '生效日期无效');
  if (!isValidAmountMinor(v.amountMinor)) add('amountMinor', '金额需为非负整数（最小货币单位），且不超过 10^12');
  if (!isValidCurrencyCode(v.currency)) add('currency', '币种需为 3 位大写 ISO 4217 代码');
  if (!CYCLE_UNITS.includes(v.cycleUnit as CycleUnit)) add('cycleUnit', '周期单位无效');
  if (!Number.isInteger(v.cycleInterval) || (v.cycleInterval as number) < 1 || (v.cycleInterval as number) > 120) add('cycleInterval', '周期间隔需为 1–120 的整数');
  return issues;
}

export function validateFxRate(value: unknown, path = 'fxRate'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (field: string, message: string) => issues.push({ path: `${path}.${field}`, message });
  if (!isObj(value)) return [{ path, message: '不是对象' }];
  const v = value;
  if (!isValidCurrencyCode(v.baseCurrency)) add('baseCurrency', '基准币种无效');
  if (!isValidCurrencyCode(v.quoteCurrency)) add('quoteCurrency', '报价币种无效');
  if (v.baseCurrency === v.quoteCurrency) add('quoteCurrency', '基准与报价币种不能相同');
  if (!isValidRateString(v.rateDecimalStr)) add('rateDecimalStr', '汇率需为正的十进制字符串，如 7.25');
  if (!isValidLocalDate(v.effectiveDate)) add('effectiveDate', '生效日期无效');
  if (v.source !== 'manual') add('source', '来源需为 manual');
  return issues;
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
    remindOffsetsDays: [...v.remindOffsetsDays],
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
