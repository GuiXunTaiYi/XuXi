export const TOP_BLUR_BAND = 24;

type BlurStop = [number, number];

export function topBlurStops(topInset: number, contentHeight: number): BlurStop[] {
  const height = Number.isFinite(contentHeight) ? Math.max(1, contentHeight) : 1;
  const top = Number.isFinite(topInset) ? Math.max(0, topInset) : 0;
  const p0 = Math.max(0.01, Math.min(0.85, top / height));
  const p1 = Math.max(p0 + 0.01, Math.min(0.95, (top + TOP_BLUR_BAND) / height));
  return [[1, 0], [0.65, p0], [0, p1]];
}
