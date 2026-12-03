import type { WidgetSnapshot } from '@subpulse/core';
import { useId, type CSSProperties } from 'react';
import { WIDGET_SIZE_LABEL, type AppData, type QuotaLayout, type WidgetConfig, type WidgetSize } from '../lib/state';
import { snapshotOf } from '../lib/widgets';
import { styleOf, widgetSpeech, WidgetView } from './WidgetPreview';

/*
 * The widgets laid out as on a phone's home screen: two columns of 2×2 cells, where a
 * 2×1 takes half a cell's height and a 2×4 the full width. Widgets keep their list
 * order; a gap stays a gap instead of being filled by a later widget.
 */

const SPAN: Record<WidgetSize, CSSProperties> = {
  compact: { gridRow: 'span 1', gridColumn: 'span 1' },
  small: { gridRow: 'span 2', gridColumn: 'span 1' },
  medium: { gridRow: 'span 2', gridColumn: 'span 2' },
};

// Track sizes and gaps come from the widget tokens: two 2×1 rows plus a gap make one 2×2.
const GRID: CSSProperties = {
  gridTemplateColumns: 'repeat(2, var(--sp-widget-small2x2-width))',
  gridAutoRows: 'var(--sp-widget-compact2x1-height)',
  columnGap: 'calc(var(--sp-widget-medium2x4-width) - 2 * var(--sp-widget-small2x2-width))',
  rowGap: 'calc(var(--sp-widget-small2x2-height) - 2 * var(--sp-widget-compact2x1-height))',
};

export const widgetTitle = (w: WidgetConfig) => `${styleOf(w.style).name} ${WIDGET_SIZE_LABEL[w.size]}`;

export function WidgetHome({
  widgets,
  data,
  show,
  onEdit,
  label = '桌面小组件排列',
  quotaLayout,
}: {
  widgets: WidgetConfig[];
  data: AppData;
  /** Applied to each snapshot before rendering (staleness, the stale demo). */
  show: (s: WidgetSnapshot) => WidgetSnapshot;
  /** Makes each widget a button that opens its editor. */
  onEdit?: (w: WidgetConfig) => void;
  label?: string;
  /** The widgets' 显示样式 (bars or rings), for quota widgets. */
  quotaLayout?: QuotaLayout;
}) {
  const base = useId();
  return (
    <ol aria-label={label} className="grid" style={GRID}>
      {widgets.map((w, i) => {
        const snap = snapshotOf(data, w);
        const shown = snap ? show(snap) : null;
        const view = shown ? <WidgetView style={w.style} size={w.size} snapshot={shown} quotaLayout={quotaLayout} /> : null;
        // A button's label hides the picture inside it; what the widget says goes in its description.
        const said = `${base}-${w.id}`;
        return (
          <li key={w.id} style={SPAN[w.size]} className="flex">
            {onEdit ? (
              <button
                type="button"
                onClick={() => onEdit(w)}
                aria-label={`编辑第 ${i + 1} 个小组件：${widgetTitle(w)}`}
                aria-describedby={shown ? said : undefined}
                className="rounded-[22px] transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-strong active:scale-[0.98]"
              >
                {view}
                {shown && (
                  <span id={said} className="sr-only">
                    {widgetSpeech(w.style, w.size, shown)}
                  </span>
                )}
              </button>
            ) : (
              view
            )}
          </li>
        );
      })}
    </ol>
  );
}
