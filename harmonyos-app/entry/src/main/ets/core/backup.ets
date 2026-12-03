import { Layouts, sanitizeLayouts } from './layouts';
import { BackupBundle, FxRate, PaymentEvent, Subscription, SubscriptionTerm } from './types';
import { isValidLocalDate } from './localDate';
import { isValidAmountMinor, isValidCurrencyCode, isValidRateString } from './money';
import { isValidTimeZone } from './timezone';
import { pickPayment } from './payments';
import { uuidv7 } from './ids';
import { CATEGORIES, CYCLE_UNITS, DECISION_STATES, STATUSES, isCredentialUrl, isSafeHttpUrl, isSafeId,
  pickFxRate, pickSubscription, pickTerm } from './validation';

export const MAX_BACKUP_CHARS = 5_000_000;

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{12,}/g,
  /\bsk-(?:or-|proj-|live-|test-)[A-Za-z0-9_-]{12,}/g,
  /\bsk-(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /AIza[0-9A-Za-z_-]{30,}/g,
  /xox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
  /\b(?:api[_ -]?key|access[_ -]?token|password|client[_ -]?secret|pair[_ -]?code)["']?\s*[:=]\s*["']?[^\s"';,]{8,}/gi,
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
  let out = text.replace(/https?:\/\/[^\s<>"'，。]+/gi, (link: string) => cleanLink(link) ? link : REDACTED);
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, REDACTED);
  }
  return out;
}


function isInstant(value: string): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));
}

function optionalInstant(value?: string | null): boolean {
  return value === undefined || value === null || isInstant(value);
}

function optionalDate(value?: string | null): boolean {
  return value === undefined || value === null || isValidLocalDate(value);
}

function whole(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export interface CanonicalHttpUrl {
  normalized: string;
  host: string;
}

export function parseCanonicalHttpUrl(raw?: string | null): CanonicalHttpUrl | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u0020\u007F\\]/.test(trimmed)) return null;
  const match = /^(https?):\/\/([^/?#]+)((?:\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?)?$/i.exec(trimmed);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const rest = match[3] ?? '';
  if (!authority || authority.includes('@') || authority.includes('%')) return null;

  let host = '';
  let portPart = '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx <= 1) return null;
    const bracketHost = authority.slice(0, closeIdx + 1).toLowerCase();
    const inner = bracketHost.slice(1, -1);
    if (!/^[0-9a-f:.]+$/.test(inner) || !inner.includes(':')) return null;
    const after = authority.slice(closeIdx + 1);
    if (after.length > 0) {
      if (!/^:\d{1,5}$/.test(after)) return null;
      const port = Number(after.slice(1));
      if (port < 1 || port > 65535) return null;
      portPart = `:${port}`;
    }
    host = bracketHost;
  } else {
    const colonIdx = authority.indexOf(':');
    if (colonIdx !== -1) {
      if (authority.indexOf(':', colonIdx + 1) !== -1) return null;
      const rawPort = authority.slice(colonIdx + 1);
      if (!/^\d{1,5}$/.test(rawPort)) return null;
      const port = Number(rawPort);
      if (port < 1 || port > 65535) return null;
      portPart = `:${port}`;
      host = authority.slice(0, colonIdx);
    } else {
      host = authority;
    }
    host = host.toLowerCase().replace(/\.+$/, '');
    if (!host || host.includes('..') || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) return null;
  }

  return {
    normalized: `${scheme}://${host}${portPart}${rest}`,
    host: host
  };
}

function isRestrictedHost(host: string): boolean {
  const clean = host.toLowerCase().replace(/\.+$/, '');
  return clean === 'claude.ai' || clean.endsWith('.claude.ai') ||
    clean === 'anthropic.com' || clean.endsWith('.anthropic.com');
}

export function isRestrictedDirectOpenUrl(link?: string | null): boolean {
  if (!link || typeof link !== 'string') return false;
  const parsed = parseCanonicalHttpUrl(link);
  if (parsed) return isRestrictedHost(parsed.host);
  const trimmed = link.trim();
  if (!trimmed) return false;
  const fallback = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#:]+)/.exec(trimmed);
  if (fallback && fallback[1]) {
    let rawHost = fallback[1];
    try {
      rawHost = decodeURIComponent(rawHost);
    } catch (_) {}
    if (isRestrictedHost(rawHost)) return true;
  }
  const bare = trimmed.split(/[/?#]/)[0];
  return isRestrictedHost(bare);
}

export function cleanLink(link?: string | null): string | null {
  if (!link || !isSafeHttpUrl(link)) return null;
  let decoded = link;
  try {
    for (let pass = 0; pass < 3 && decoded.includes('%'); pass++) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
  } catch (_) {
    return null;
  }
  if (isCredentialUrl(link) || isCredentialUrl(decoded) || containsSecretLike(decoded) || decoded.includes('\\')) return null;
  return link.trim();
}

export function safeActionUrl(link?: string | null): string | null {
  const cleaned = cleanLink(link);
  if (!cleaned) return null;
  const parsed = parseCanonicalHttpUrl(cleaned);
  if (!parsed || isRestrictedHost(parsed.host)) return null;
  return parsed.normalized;
}

export function validateSubscription(sub: Subscription): boolean {
  return !!sub && isSafeId(sub.id) && typeof sub.name === 'string' && sub.name.trim().length > 0 &&
    sub.name.length <= 80 && CATEGORIES.includes(sub.category) && STATUSES.includes(sub.status) &&
    isValidTimeZone(sub.billingZone) && whole(sub.anchorDay, 1, 31) &&
    sub.monthEndPolicy === 'clamp_to_month_end' && isValidLocalDate(sub.nextRenewalLocalDate) &&
    optionalInstant(sub.renewalAtUtc) && optionalDate(sub.cancelByLocalDate) &&
    (sub.cancelActionUrl === undefined || sub.cancelActionUrl === null ||
      sub.cancelActionUrl === '' || isSafeHttpUrl(sub.cancelActionUrl)) &&
    DECISION_STATES.includes(sub.decisionState) && typeof sub.autoRenew === 'boolean' &&
    Array.isArray(sub.remindOffsetsDays) && sub.remindOffsetsDays.every((d) => whole(d, 0, 60)) &&
    typeof sub.notes === 'string' && isInstant(sub.createdAtUtc) && isInstant(sub.updatedAtUtc) &&
    optionalInstant(sub.deletedAtUtc);
}

export function validateTerm(term: SubscriptionTerm): boolean {
  return !!term && isSafeId(term.id) && isSafeId(term.subscriptionId) &&
    isValidLocalDate(term.effectiveFromLocalDate) && isValidAmountMinor(term.amountMinor) &&
    isValidCurrencyCode(term.currency) && CYCLE_UNITS.includes(term.cycleUnit) && whole(term.cycleInterval, 1, 120);
}

export function validateRate(rate: FxRate): boolean {
  return !!rate && isValidCurrencyCode(rate.baseCurrency) && isValidCurrencyCode(rate.quoteCurrency) &&
    rate.baseCurrency !== rate.quoteCurrency && isValidLocalDate(rate.effectiveDate) &&
    typeof rate.rateDecimalStr === 'string' &&
    isValidRateString(rate.rateDecimalStr) && rate.source === 'manual';
}

export function validatePayment(payment: PaymentEvent): boolean {
  return !!payment && isSafeId(payment.id) && isSafeId(payment.subscriptionId) &&
    isValidLocalDate(payment.paidLocalDate) && isValidAmountMinor(payment.amountMinor) &&
    isValidCurrencyCode(payment.currency) && optionalDate(payment.billingOccurrence) &&
    typeof payment.note === 'string' && payment.note.length <= 200 &&
    typeof payment.createdAtUtc === 'string' && !Number.isNaN(Date.parse(payment.createdAtUtc));
}

export interface BackupImport {
  bundle: BackupBundle;
  scrubbedRecords: number;
  layouts?: Layouts;
}

export function validateBundle(bundle: BackupBundle): void {
  if (!bundle || bundle.schemaVersion !== 1) throw new Error('需要 schemaVersion 1 的备份');
  if (!isValidCurrencyCode(bundle.displayCurrency) || !isValidTimeZone(bundle.displayZone)) {
    throw new Error('主币种或展示时区无效');
  }
  if (!Array.isArray(bundle.subscriptions) || !Array.isArray(bundle.terms) ||
    !Array.isArray(bundle.fxRates) || (bundle.payments !== undefined && !Array.isArray(bundle.payments))) {
    throw new Error('缺少备份数据表或格式有误');
  }

  const subIds = new Set<string>();
  const termIds = new Set<string>();
  const termOwners = new Set<string>();
  const paymentIds = new Set<string>();
  for (const row of bundle.subscriptions) {
    if (!validateSubscription(row) || subIds.has(row.id)) throw new Error('订阅无效或编号重复');
    subIds.add(row.id);
  }
  for (const row of bundle.terms) {
    if (!validateTerm(row) || termIds.has(row.id) || !subIds.has(row.subscriptionId)) {
      throw new Error('价格条款无效、编号重复或缺少归属订阅');
    }
    termIds.add(row.id);
    termOwners.add(row.subscriptionId);
  }
  if (bundle.subscriptions.some((sub) => !sub.deletedAtUtc && !termOwners.has(sub.id))) {
    throw new Error('有订阅缺少价格条款');
  }
  for (const row of bundle.payments ?? []) {
    if (!validatePayment(row) || paymentIds.has(row.id) || !subIds.has(row.subscriptionId)) {
      throw new Error('实付记录无效、编号重复或缺少归属订阅');
    }
    paymentIds.add(row.id);
  }
  if (bundle.fxRates.some((row) => !validateRate(row))) throw new Error('手动汇率无效');
}

export function scrubBackup(source: BackupBundle, time: string): BackupImport {
  let scrubbedRecords = 0;
  const owners = new Map<string, string>();
  const subscriptions = source.subscriptions.map((row): Subscription => {
    const picked = pickSubscription(row);
    if (containsSecretLike(picked.id)) picked.id = uuidv7();
    owners.set(row.id, picked.id);
    picked.name = redactSecrets(picked.name);
    picked.notes = redactSecrets(picked.notes);
    picked.cancelActionUrl = safeActionUrl(picked.cancelActionUrl);
    if (picked.id !== row.id || picked.name !== row.name.trim() || picked.notes !== row.notes ||
      picked.cancelActionUrl !== (row.cancelActionUrl?.trim() || null)) scrubbedRecords++;
    return picked;
  });
  const payments = (source.payments ?? []).map((row): PaymentEvent => {
    const picked = pickPayment(row);
    if (containsSecretLike(picked.id)) picked.id = uuidv7();
    picked.subscriptionId = owners.get(row.subscriptionId) ?? row.subscriptionId;
    picked.note = redactSecrets(picked.note).slice(0, 200);
    if (picked.note !== row.note || picked.id !== row.id) scrubbedRecords++;
    return picked;
  });
  const terms = source.terms.map((row): SubscriptionTerm => {
    const picked = pickTerm(row);
    if (containsSecretLike(picked.id)) {
      picked.id = uuidv7();
      scrubbedRecords++;
    }
    picked.subscriptionId = owners.get(row.subscriptionId) ?? row.subscriptionId;
    return picked;
  });
  const bundle: BackupBundle = {
    schemaVersion: 1, exportedAtUtc: time, displayCurrency: source.displayCurrency, displayZone: source.displayZone,
    subscriptions: subscriptions, terms: terms,
    fxRates: source.fxRates.map((row) => pickFxRate(row)), payments: payments
  };
  return { bundle: bundle, scrubbedRecords: scrubbedRecords };
}

export function parseBackup(input: string): BackupImport {
  if (input.length > MAX_BACKUP_CHARS) throw new Error('备份文件大于 5 MB');
  let bundle: BackupBundle;
  try {
    bundle = JSON.parse(input) as BackupBundle;
  } catch (_) {
    throw new Error('文件不是有效的 JSON');
  }
  validateBundle(bundle);
  const imported = scrubBackup(bundle, isInstant(bundle.exportedAtUtc) ? bundle.exportedAtUtc : new Date(0).toISOString());
  if (bundle.layouts !== undefined || bundle.quotaLayout !== undefined) {
    imported.layouts = sanitizeLayouts(bundle.layouts, bundle.quotaLayout);
  }
  return imported;
}

export function serializeBackup(source: BackupBundle, layouts?: Layouts): string {
  const bundle = scrubBackup(source, new Date().toISOString()).bundle;
  if (layouts) bundle.layouts = sanitizeLayouts(layouts);
  return JSON.stringify(bundle, null, 2) + '\n';
}
