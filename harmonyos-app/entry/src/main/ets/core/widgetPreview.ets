import { WidgetLayout, WidgetStyle } from './types';
import { STORE_OFFLINE } from './edition';
import { WIDGET_STYLE_KEYS, isWidgetStyle } from './widgetConfig';
import { WidgetSize, compact2x1, medium2x4, small2x2 } from '../theme/Tokens';

export const WIDGET_GRID_GAP = 16;
export const WIDGET_GRID_PITCH = (small2x2.height + WIDGET_GRID_GAP) / 2;
export const WIDGET_GRID_SLOT = WIDGET_GRID_PITCH - WIDGET_GRID_GAP;

export function widgetPreviewStyles(storeOffline: boolean = STORE_OFFLINE): WidgetStyle[] {
  return WIDGET_STYLE_KEYS.filter((style) => isWidgetStyle(style, storeOffline));
}

export function widgetPreviewSize(layout: WidgetLayout): WidgetSize {
  return layout === 'compact' ? compact2x1 : layout === 'medium' ? medium2x4 : small2x2;
}

export function widgetPreviewScale(availableWidth: number, designWidth: number): number {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return 1;
  return Math.min(1, availableWidth / designWidth);
}

export function widgetGridHeight(rows: number, scale: number): number {
  return Math.max(0, rows * WIDGET_GRID_PITCH - WIDGET_GRID_GAP) * scale;
}

export function widgetGridY(row: number, layout: WidgetLayout, scale: number): number {
  const offset = layout === 'compact' ? (WIDGET_GRID_SLOT - compact2x1.height) / 2 : 0;
  return (row * WIDGET_GRID_PITCH + offset) * scale;
}
