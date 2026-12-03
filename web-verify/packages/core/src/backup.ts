import { isValidCurrencyCode } from './money';
import { isValidTimeZone } from './timezone';
import { pickPayment, validatePayment } from './payments';
import { isCredentialUrl } from './validation';
import type { BackupBundle, FxRate, PaymentEvent, Subscription, SubscriptionTerm } from './types';
import {
  pickFxRate,
  pickSubscription,
  pickTerm,
  validateFxRate,
  validateSubscription,
  validateTerm,
  type ValidationIssue,
} from './validation';

export const BACKUP_SCHEMA_VERSION = 1 as const;

/**
 * Patterns for credentials that must never leave the device inside a backup.
 * Matches are redacted from free-text fields on export and flagged on import.
 */
const SECRET_PATTERNS: RegExp[] = [
  // Word-boundary + digit lookahead so hyphenated prose ("task-management") never matches.
  /(?<![A-Za-z0-9])sk-ant-(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])sk-(?:or-|proj-|live-|test-)?(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /xox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
];

export const REDACTED = '[已移除疑似密钥]';

export function containsSecretLike(text: string): boolean {
  return SECRET_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, REDACTED);
  }
  return out;
}

/** Redact credential-like text; a cancel URL carrying a credential is dropped entirely. */
function scrubSubscription(s: Subscription): Subscription {
  return {
    ...s,
    name: redactSecrets(s.name),
    notes: redactSecrets(s.notes),
    cancelActionUrl: s.cancelActionUrl && (containsSecretLike(s.cancelActionUrl) || isCredentialUrl(s.cancelActionUrl)) ? null : (s.cancelActionUrl ?? null),
  };
}

export interface BackupSource {
  displayCurrency: string;
  displayZone: string;
  subscriptions: readonly Subscription[];
  terms: readonly SubscriptionTerm[];
  fxRates: readonly FxRate[];
  payments?: readonly PaymentEvent[];
}

const scrubPayment = (p: PaymentEvent): PaymentEvent => ({ ...p, note: redactSecrets(p.note) });

/**
 * Build a versioned backup. Objects are rebuilt from a field whitelist so no
 * extra properties (tokens, keys, caches) can ride along, and free text is
 * scrubbed of anything that looks like a credential.
 */
export function createBackup(source: BackupSource, nowUtc: string | number | Date = Date.now()): BackupBundle {
  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAtUtc: new Date(typeof nowUtc === 'string' ? Date.parse(nowUtc) : nowUtc).toISOString(),
    displayCurrency: source.displayCurrency,
    displayZone: source.displayZone,
    subscriptions: source.subscriptions.map((s) => {
      const picked = pickSubscription(s);
      return scrubSubscription(picked);
    }),
    terms: source.terms.map(pickTerm),
    fxRates: source.fxRates.map(pickFxRate),
    payments: (source.payments ?? []).map((p) => scrubPayment(pickPayment(p))),
  };
}

export function serializeBackup(bundle: BackupBundle): string {
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

export type BackupParseResult =
  | { ok: true; bundle: BackupBundle; warnings: string[] }
  | { ok: false; errors: ValidationIssue[] };

const MAX_BACKUP_CHARS = 5_000_000;

/** Validate an untrusted backup (string or parsed JSON). Unknown fields are dropped. */
export function parseBackup(input: unknown): BackupParseResult {
  let data: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_BACKUP_CHARS) return { ok: false, errors: [{ path: '$', message: '文件过大（> 5MB）' }] };
    try {
      data = JSON.parse(input);
    } catch {
      return { ok: false, errors: [{ path: '$', message: '不是有效的 JSON 文件' }] };
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, errors: [{ path: '$', message: '备份内容需为 JSON 对象' }] };
  }
  const d = data as Record<string, unknown>;
  const errors: ValidationIssue[] = [];
  if (d.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    errors.push({ path: 'schemaVersion', message: `不支持的备份版本：${String(d.schemaVersion)}（需要 ${BACKUP_SCHEMA_VERSION}）` });
    return { ok: false, errors };
  }
  if (!isValidCurrencyCode(d.displayCurrency)) errors.push({ path: 'displayCurrency', message: '主币种无效' });
  if (!isValidTimeZone(d.displayZone)) errors.push({ path: 'displayZone', message: '展示时区无效' });
  for (const key of ['subscriptions', 'terms', 'fxRates'] as const) {
    if (!Array.isArray(d[key])) errors.push({ path: key, message: '需为数组' });
  }
  // `payments` arrived after schemaVersion 1 shipped: optional, but must be an array when present.
  if (d.payments !== undefined && !Array.isArray(d.payments)) errors.push({ path: 'payments', message: '需为数组' });
  if (errors.length > 0) return { ok: false, errors };

  const subs = d.subscriptions as unknown[];
  const terms = d.terms as unknown[];
  const rates = d.fxRates as unknown[];
  subs.forEach((s, i) => errors.push(...validateSubscription(s, `subscriptions[${i}]`)));
  terms.forEach((t, i) => errors.push(...validateTerm(t, `terms[${i}]`)));
  rates.forEach((r, i) => errors.push(...validateFxRate(r, `fxRates[${i}]`)));
  const pays = (d.payments as unknown[] | undefined) ?? [];
  pays.forEach((p, i) => errors.push(...validatePayment(p, `payments[${i}]`)));
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 50) };

  const subscriptions = (subs as Subscription[]).map(pickSubscription);
  const ids = new Set<string>();
  subscriptions.forEach((s, i) => {
    if (ids.has(s.id)) errors.push({ path: `subscriptions[${i}].id`, message: `重复的订阅 id：${s.id}` });
    ids.add(s.id);
  });
  const termList = (terms as SubscriptionTerm[]).map(pickTerm);
  const termIds = new Set<string>();
  termList.forEach((t, i) => {
    if (termIds.has(t.id)) errors.push({ path: `terms[${i}].id`, message: `重复的价格版本 id：${t.id}` });
    termIds.add(t.id);
    if (!ids.has(t.subscriptionId)) errors.push({ path: `terms[${i}].subscriptionId`, message: `价格版本引用了不存在的订阅：${t.subscriptionId}` });
  });
  for (const s of subscriptions) {
    if (!s.deletedAtUtc && !termList.some((t) => t.subscriptionId === s.id)) {
      errors.push({ path: `subscriptions(${s.id})`, message: `订阅「${s.name}」缺少价格版本` });
    }
  }
  const paymentList = (pays as PaymentEvent[]).map(pickPayment);
  const paymentIds = new Set<string>();
  paymentList.forEach((p, i) => {
    if (paymentIds.has(p.id)) errors.push({ path: `payments[${i}].id`, message: `重复的实付记录 id：${p.id}` });
    paymentIds.add(p.id);
    if (!ids.has(p.subscriptionId)) errors.push({ path: `payments[${i}].subscriptionId`, message: `实付记录引用了不存在的订阅：${p.subscriptionId}` });
  });
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, 50) };

  const warnings: string[] = [];
  const cleaned = subscriptions.map((s) => {
    if (containsSecretLike(s.notes) || containsSecretLike(s.name) || (s.cancelActionUrl && (containsSecretLike(s.cancelActionUrl) || isCredentialUrl(s.cancelActionUrl)))) {
      const scrubbed = scrubSubscription(s);
      warnings.push(`「${scrubbed.name}」中含疑似密钥，已在导入时移除`);
      return scrubbed;
    }
    return s;
  });
  const cleanedPayments = paymentList.map((p) => {
    if (!containsSecretLike(p.note)) return p;
    warnings.push(`一条实付记录的备注中含疑似密钥，已在导入时移除`);
    return scrubPayment(p);
  });

  return {
    ok: true,
    warnings,
    bundle: {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAtUtc: typeof d.exportedAtUtc === 'string' ? d.exportedAtUtc : new Date(0).toISOString(),
      displayCurrency: d.displayCurrency as string,
      displayZone: d.displayZone as string,
      subscriptions: cleaned,
      terms: termList,
      fxRates: (rates as FxRate[]).map(pickFxRate),
      payments: cleanedPayments,
    },
  };
}
