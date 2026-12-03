import type { FxRate, PaymentEvent, QuotaReading, ReminderSchedule, Subscription, SubscriptionTerm, WidgetSnapshot } from '@subpulse/core';

export type ThemePref = 'system' | 'light' | 'dark';
export type FrameMode = 'phone' | 'full' | 'widgets';
export type TabKey = 'today' | 'subs' | 'usage' | 'settings';
/** Home-screen widget designs (rendered by components/WidgetPreview). */
export type WidgetStyleKey = 'summary' | 'countdown' | 'timeline' | 'ledger' | 'calendar' | 'quota';
export const WIDGET_STYLE_KEYS: readonly WidgetStyleKey[] = ['countdown', 'timeline', 'ledger', 'calendar', 'quota', 'summary'];
/** 2×1, 2×2 and 2×4 on a home-screen grid. */
export type WidgetSize = 'compact' | 'small' | 'medium';
export const WIDGET_SIZES: readonly WidgetSize[] = ['compact', 'small', 'medium'];
export const WIDGET_SIZE_LABEL: Record<WidgetSize, string> = { compact: '2×1', small: '2×2', medium: '2×4' };
/** Most widgets one home screen holds. */
export const MAX_WIDGETS = 8;

/** One widget on the (previewed) home screen. */
export interface WidgetConfig {
  id: string;
  style: WidgetStyleKey;
  size: WidgetSize;
  /** The subscriptions it counts; null = all of them. */
  subscriptionIds: string[] | null;
}
export type QuotaLayout = 'bars' | 'cards';
/** The pages whose layout can be set on its own (设置 → 显示样式). */
export type LayoutSurface = 'today' | 'subs' | 'usage' | 'widgets';
export const LAYOUT_SURFACES: readonly LayoutSurface[] = ['today', 'subs', 'usage', 'widgets'];
export const LAYOUT_SURFACE_LABEL: Record<LayoutSurface, string> = { today: '概览', subs: '订阅', usage: '用量', widgets: '桌面小组件' };
export const LAYOUT_LABEL: Record<QuotaLayout, string> = { bars: '长条', cards: '卡片' };
export type Layouts = Record<LayoutSurface, QuotaLayout>;

/**
 * Each page's layout from a stored value; a page without a readable one takes the old single
 * `quotaLayout` (saves from before pages could differ), then bars.
 */
export function sanitizeLayouts(stored: unknown, legacy?: unknown): Layouts {
  const rec = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const fallback: QuotaLayout = legacy === 'cards' ? 'cards' : 'bars';
  const one = (v: unknown): QuotaLayout => (v === 'bars' || v === 'cards' ? v : fallback);
  return { today: one(rec.today), subs: one(rec.subs), usage: one(rec.usage), widgets: one(rec.widgets) };
}

/** 'bars' / 'cards' when every page agrees, else 'mixed'. */
export function layoutsSummary(l: Layouts): QuotaLayout | 'mixed' {
  const first = l[LAYOUT_SURFACES[0]!];
  return LAYOUT_SURFACES.every((s) => l[s] === first) ? first : 'mixed';
}
export const QUOTA_REFRESH_MINUTES = [0, 5, 15, 30] as const;
export type QuotaRefreshMin = (typeof QUOTA_REFRESH_MINUTES)[number];
export type UsageScenarioId = 'normal' | 'stalled' | 'unassigned' | 'unpriced';

export interface Settings {
  displayCurrency: string;
  /** Decides "today" on the dashboard only; never touches billing dates. */
  displayZone: string;
  theme: ThemePref;
  frameMode: FrameMode;
  /** The home-screen widgets, in screen order (preview only; a device pref, never in a backup). */
  widgets: WidgetConfig[];
  /** Bars or cards, per page: Today's plan limits, the subscription list, the usage tab's plan limits, the quota widgets. */
  layouts: Layouts;
  /** Show the rolling 5-hour window next to the weekly / monthly limit. */
  quotaFiveHour: boolean;
  /** Minutes between automatic quota refreshes while the app is open; 0 = only on open / return. */
  quotaAutoRefreshMin: QuotaRefreshMin;
}

export interface AppData {
  subscriptions: Subscription[];
  terms: SubscriptionTerm[];
  fxRates: FxRate[];
  /** Confirmed real charges — the only source for "spent". */
  payments: PaymentEvent[];
  /** `subscriptionId:occurrence` keys the user said were not charged. */
  dismissedCharges: string[];
  reminders: ReminderSchedule[];
  /** Snapshot over every subscription. */
  widgetSnapshot: WidgetSnapshot | null;
  /** Snapshots of widgets that count only some subscriptions, by widget id. */
  widgetSnapshots: Record<string, WidgetSnapshot>;
  /** The quota gateway's last answer, for the widget snapshots (only for the scenario it was fetched for). */
  quotaReadings: { scenarioId: UsageScenarioId; readings: QuotaReading[]; /** When that request was sent; an older request's answer never replaces it. */ requestedAtMs: number } | null;
  usage: {
    scenarioId: UsageScenarioId;
    /** User claims per scenario: itemId → subscriptionId. */
    assignments: Partial<Record<UsageScenarioId, Record<string, string>>>;
  };
}

export interface PersistedState {
  version: 1;
  /** Monotonic save revision used for cross-tab optimistic concurrency. */
  rev?: number;
  settings: Settings;
  data: AppData;
}

export const SUPPORTED_CURRENCIES = ['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'SGD', 'TWD', 'KRW', 'CAD', 'AUD'] as const;

export function defaultDisplayZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}
