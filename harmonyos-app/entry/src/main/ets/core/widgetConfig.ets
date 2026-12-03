import { QuotaLayout } from './layouts';
import { STORE_OFFLINE } from './edition';
import { BackupBundle, Subscription, WidgetQuota, WidgetSnapshot, WidgetStyle } from './types';
import { UsageScenarioId, buildMockQuotas } from './mockUsage';
import { WIDGET_MAX_QUOTAS, buildWidgetSnapshot, isSnapshotStale } from './widget';

/*
 * Per-card settings for the real home-screen cards: each placed card (by its system form id)
 * may show a design other than the one it was added with, and may count only some
 * subscriptions. A card that counts only some gets a snapshot of its own, built from the
 * same inputs, so its totals, next charge and plan limits cover only those. A device pref:
 * it lives next to the ledger, never in a backup.
 */

export const WIDGET_STYLE_KEYS: WidgetStyle[] = ['countdown', 'timeline', 'ledger', 'calendar', 'quota', 'summary'];

export interface WidgetInstanceConfig {
  formId: string;
  style: WidgetStyle;
  /** The subscriptions it counts; null = all of them (new ones included). */
  subscriptionIds: string[] | null;
}

/** Minutes between automatic quota refreshes while the app is open; 0 = only on open / return. */
export const QUOTA_REFRESH_MINUTES: number[] = [0, 5, 15, 30];
export const DEFAULT_QUOTA_REFRESH_MIN = 15;

export function isWidgetStyle(v: string, storeOffline: boolean = STORE_OFFLINE): boolean {
  return WIDGET_STYLE_KEYS.includes(v as WidgetStyle) && !(storeOffline && v === 'quota');
}

export function supportedWidgetStyle(style: WidgetStyle, storeOffline: boolean = STORE_OFFLINE): WidgetStyle {
  return storeOffline && style === 'quota' ? 'summary' : style;
}

export function normalizeQuotaRefreshMin(v: number | undefined): number {
  return v !== undefined && QUOTA_REFRESH_MINUTES.includes(v) ? v : DEFAULT_QUOTA_REFRESH_MIN;
}

/**
 * Stored card settings, with anything unreadable dropped. Only an explicit null counts every
 * subscription: a damaged pick drops its entry instead of widening it to numbers it was never
 * meant to show (the card then falls back to its own design over every subscription).
 */
export function sanitizeWidgetConfigs(v: WidgetInstanceConfig[] | undefined): WidgetInstanceConfig[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: WidgetInstanceConfig[] = [];
  for (const w of v) {
    if (!w || typeof w !== 'object' || typeof w.formId !== 'string' || !w.formId || seen.has(w.formId) ||
      typeof w.style !== 'string' || !isWidgetStyle(w.style, false)) continue;
    let ids: string[] | null = null;
    if (w.subscriptionIds !== null) {
      if (!Array.isArray(w.subscriptionIds)) continue;
      const unique = new Set<string>();
      for (const id of w.subscriptionIds) {
        if (typeof id === 'string' && id !== '') unique.add(id);
      }
      ids = Array.from(unique);
      if (ids.length === 0) continue;
    }
    seen.add(w.formId);
    out.push({ formId: w.formId, style: supportedWidgetStyle(w.style), subscriptionIds: ids });
  }
  return out;
}

export function widgetConfigFor(configs: WidgetInstanceConfig[] | undefined, formId: string): WidgetInstanceConfig | null {
  return (configs ?? []).find((c) => c.formId === formId) ?? null;
}

export function firstWidgetSnapshot(scope: string[] | null, revision: number | undefined, scoped: WidgetSnapshot | null,
  readShared: () => WidgetSnapshot | null, now: number): WidgetSnapshot | null {
  if (scope) {
    if (scoped) scoped.stale = scoped.stale || scoped.snapshotRev !== revision || isSnapshotStale(scoped, now);
    return scoped;
  }
  if (revision === undefined) return null;
  const shared = readShared();
  if (!shared || shared.snapshotRev !== revision) return null;
  shared.stale = shared.stale || isSnapshotStale(shared, now);
  return shared;
}

export function reconcileRestoredWidgetConfigs(configs: WidgetInstanceConfig[] | undefined,
  subscriptions: Subscription[]): WidgetInstanceConfig[] {
  const available = new Set<string>(subscriptions.filter((sub) => !sub.deletedAtUtc).map((sub) => sub.id));
  return sanitizeWidgetConfigs(configs).map((config): WidgetInstanceConfig => {
    const matched = config.subscriptionIds?.filter((id) => available.has(id));
    return { formId: config.formId, style: config.style, subscriptionIds: matched?.length ? matched : null };
  });
}

export interface ScopeText {
  text: string;
  missing: boolean;
}

/** Which subscriptions a card counts, in a few words. */
export function widgetScopeText(ids: string[] | null, subscriptions: Subscription[]): ScopeText {
  if (!ids) return { text: '全部订阅', missing: false };
  const picked = new Set<string>(ids);
  const names = subscriptions.filter((s) => !s.deletedAtUtc && picked.has(s.id)).map((s) => s.name);
  if (names.length === 0) return { text: '所选订阅都已删除', missing: true };
  return { text: names.length <= 2 ? names.join('、') : `${names[0]}等 ${names.length} 个订阅`, missing: false };
}

/**
 * The widget snapshot over every subscription (ids = null) or over only some. Plan limits come
 * from the demo scenario, or from the Relay when connected; Relay quota pools are not tied to a
 * subscription, so a card counting only some shows none rather than borrowing every plan's numbers.
 */
export function buildLedgerSnapshot(book: BackupBundle, scenario: UsageScenarioId, nowMs: number, previousRev: number,
  relayQuotas: WidgetQuota[] | null, ids: string[] | null, quotaLayout: QuotaLayout = 'bars',
  dismissedQuotas: string[] = []): WidgetSnapshot {
  const pick: Set<string> | null = ids ? new Set<string>(ids) : null;
  const subs = pick ? book.subscriptions.filter((s) => pick.has(s.id)) : book.subscriptions;
  const active = subs.filter((s) => !s.deletedAtUtc && s.status === 'active');
  const snapshot = buildWidgetSnapshot({
    subscriptions: subs, terms: book.terms, fxRates: book.fxRates,
    displayCurrency: book.displayCurrency, displayZone: book.displayZone, nowUtc: nowMs,
    previousRev: previousRev, quotas: STORE_OFFLINE || relayQuotas
      ? undefined : buildMockQuotas(scenario, active, nowMs, false, dismissedQuotas)
  });
  if (!STORE_OFFLINE && relayQuotas) snapshot.quotas = pick ? [] : relayQuotas.slice(0, WIDGET_MAX_QUOTAS);
  snapshot.quotaLayout = quotaLayout;
  return snapshot;
}
