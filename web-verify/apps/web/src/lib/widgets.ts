import { buildWidgetSnapshot, uuidv7, type WidgetSnapshot } from '@subpulse/core';
import { MAX_WIDGETS, WIDGET_SIZES, WIDGET_STYLE_KEYS, type AppData, type PersistedState, type WidgetConfig, type WidgetSize, type WidgetStyleKey } from './state';

/*
 * The previewed home screen: a list of widgets, each with its own design, size and
 * the subscriptions it counts. A widget that counts every subscription renders the
 * shared snapshot; one that counts only some gets a snapshot of its own, built from
 * the same inputs, so its totals, next charge and plan limits cover only those.
 */

const isStyle = (v: unknown): v is WidgetStyleKey => WIDGET_STYLE_KEYS.includes(v as WidgetStyleKey);
const isSize = (v: unknown): v is WidgetSize => WIDGET_SIZES.includes(v as WidgetSize);

/** A first home screen. `legacyStyle` is the single design chosen before there could be several. */
export function defaultWidgets(legacyStyle?: unknown): WidgetConfig[] {
  const first: WidgetStyleKey = isStyle(legacyStyle) ? legacyStyle : 'countdown';
  const second: WidgetStyleKey = first === 'quota' ? 'countdown' : 'quota';
  const wide: WidgetStyleKey = first === 'timeline' ? 'calendar' : 'timeline';
  return [
    { id: 'w-1', style: first, size: 'small', subscriptionIds: null },
    { id: 'w-2', style: second, size: 'small', subscriptionIds: null },
    { id: 'w-3', style: wide, size: 'medium', subscriptionIds: null },
  ];
}

/**
 * Stored widgets, with anything unreadable dropped; no list at all yields the default screen.
 * Only an explicit null counts every subscription: a damaged pick drops its widget instead of
 * widening it to numbers it was never meant to show.
 */
export function sanitizeWidgets(v: unknown, legacyStyle?: unknown): WidgetConfig[] {
  if (!Array.isArray(v)) return defaultWidgets(legacyStyle);
  const seen = new Set<string>();
  const out: WidgetConfig[] = [];
  for (const w of v as Array<Partial<WidgetConfig> | null>) {
    if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !w.id || seen.has(w.id) || !isStyle(w.style) || !isSize(w.size)) continue;
    let ids: string[] | null = null;
    if (w.subscriptionIds !== null) {
      if (!Array.isArray(w.subscriptionIds)) continue;
      ids = [...new Set(w.subscriptionIds.filter((x): x is string => typeof x === 'string' && x !== ''))];
      if (ids.length === 0) continue;
    }
    seen.add(w.id);
    out.push({ id: w.id, style: w.style, size: w.size, subscriptionIds: ids });
    if (out.length === MAX_WIDGETS) break;
  }
  return out;
}

/** What the snapshots depend on: which widgets count only some subscriptions, and which. Order, design and size do not matter. */
export const snapshotInputsKey = (widgets: readonly WidgetConfig[]): string =>
  widgets
    .filter((w) => w.subscriptionIds)
    .map((w) => `${w.id}:${w.subscriptionIds!.join(',')}`)
    .sort()
    .join('|');

export const newWidgetId = (nowMs = Date.now()) => uuidv7(nowMs);

/** Snapshot inputs shared by every widget. */
type Inputs = Pick<PersistedState, 'settings' | 'data'>;

function snapshotFor(s: Inputs, subscriptionIds: readonly string[] | null, previousRev: number, nowMs: number): WidgetSnapshot {
  const live = s.data.subscriptions.filter((x) => !x.deletedAtUtc);
  const pick = subscriptionIds ? new Set(subscriptionIds) : null;
  const fed = s.data.quotaReadings;
  return buildWidgetSnapshot({
    subscriptions: pick ? live.filter((x) => pick.has(x.id)) : live,
    terms: s.data.terms,
    fxRates: s.data.fxRates,
    displayCurrency: s.settings.displayCurrency,
    displayZone: s.settings.displayZone,
    nowUtc: nowMs,
    previousRev,
    // The gateway's last answer for the scenario on screen; before one arrives, no quota data at all.
    quotas: fed && fed.scenarioId === s.data.usage.scenarioId ? fed.readings : undefined,
  });
}

/** The shared snapshot plus one per widget that counts only some subscriptions. */
export function deriveWidgetSnapshots(s: PersistedState, nowMs: number): Pick<AppData, 'widgetSnapshot' | 'widgetSnapshots'> {
  const widgetSnapshots: Record<string, WidgetSnapshot> = {};
  for (const w of s.settings.widgets) {
    if (w.subscriptionIds) widgetSnapshots[w.id] = snapshotFor(s, w.subscriptionIds, s.data.widgetSnapshots[w.id]?.snapshotRev ?? 0, nowMs);
  }
  return { widgetSnapshot: snapshotFor(s, null, s.data.widgetSnapshot?.snapshotRev ?? 0, nowMs), widgetSnapshots };
}

/** A draft widget's snapshot, for the editor's live preview (not persisted). */
export const draftSnapshot = (s: Inputs, subscriptionIds: readonly string[] | null, nowMs: number) => snapshotFor(s, subscriptionIds, 0, nowMs);

/** What a widget renders: its own snapshot when it counts only some subscriptions. */
export function snapshotOf(data: AppData, w: WidgetConfig): WidgetSnapshot | null {
  // Never fall back to the shared snapshot: that would show other subscriptions' numbers.
  return w.subscriptionIds ? (data.widgetSnapshots[w.id] ?? null) : data.widgetSnapshot;
}
