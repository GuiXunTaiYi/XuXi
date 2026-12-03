export type QuotaLayout = 'bars' | 'cards';
export type LayoutSurface = 'today' | 'subs' | 'usage' | 'widgets';

export interface Layouts {
  today: QuotaLayout;
  subs: QuotaLayout;
  usage: QuotaLayout;
  widgets: QuotaLayout;
}

export const LAYOUT_SURFACES: LayoutSurface[] = ['today', 'subs', 'usage', 'widgets'];

export function normalizeQuotaLayout(value: string | undefined): QuotaLayout {
  return value === 'cards' ? 'cards' : 'bars';
}

function validLayout(value: string | undefined, fallback: QuotaLayout): QuotaLayout {
  return value === 'cards' || value === 'bars' ? value : fallback;
}

/** The legacy switch applied to Usage only. Per-surface preferences take precedence. */
export function sanitizeLayouts(stored?: Partial<Layouts> | null, legacy?: string): Layouts {
  const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : null;
  return {
    today: validLayout(value?.today, 'bars'),
    subs: validLayout(value?.subs, 'bars'),
    usage: value ? validLayout(value.usage, 'bars') : normalizeQuotaLayout(legacy),
    widgets: validLayout(value?.widgets, 'bars')
  };
}

export function layoutFor(layouts: Layouts, surface: LayoutSurface): QuotaLayout {
  switch (surface) {
    case 'today': return layouts.today;
    case 'subs': return layouts.subs;
    case 'usage': return layouts.usage;
    case 'widgets': return layouts.widgets;
  }
}

export function layoutsSummary(layouts: Layouts): QuotaLayout | 'mixed' {
  return LAYOUT_SURFACES.every((surface) => layoutFor(layouts, surface) === layouts.today) ? layouts.today : 'mixed';
}
