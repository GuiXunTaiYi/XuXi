import { localDateInZone, seasonOf, type Season } from '@subpulse/core';
import { useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { useStore } from '../lib/store';

/*
 * Page-header art: a soft watercolor wash with hairline geometry, feathered in
 * on the right of the header (styles: `.season-*` in index.css).
 *   season → palette + one motif (spring petals, summer sun and wave,
 *            autumn ginkgo and crescent, winter diamond star)
 *   page   → the geometry (overview: concentric rings; subscriptions: an orbit;
 *            usage: a gauge-like arc; settings: a grid)
 * 4 × 4 combinations from two small tables, so every page differs while the
 * season keeps them one family. Decoration only: aria-hidden, no pointer events.
 */

export type HeaderPage = 'today' | 'subs' | 'usage' | 'settings';

/* A session-only preview of another season (Settings → 头图季节); never stored. */
let preview: Season | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function setSeasonPreview(s: Season | null) {
  preview = s;
  listeners.forEach((l) => l());
}
export const useSeasonPreview = () => useSyncExternalStore(subscribe, () => preview, () => null);

/** The season by date in the display zone (solar terms; southern zones flipped). */
export function useDateSeason(): Season {
  const { nowMs, settings } = useStore();
  return seasonOf(localDateInZone(nowMs, settings.displayZone), settings.displayZone);
}

export function useSeason(): Season {
  const auto = useDateSeason();
  return useSeasonPreview() ?? auto;
}

/** Motifs drawn around (0, 0), about 28 px across. */
const MOTIF: Record<Season, ReactNode> = {
  spring: (
    <>
      <path d="M0 -12 C8 -7 8 3 0 9 C-8 3 -8 -7 0 -12 Z" />
      <path d="M10 6 C17 11 15 19 6 19 C5 13 6 9 10 6 Z" />
    </>
  ),
  summer: (
    <>
      <circle r="9" />
      <path d="M-16 17 c5.3 -3 10.7 -3 16 0 s10.7 3 16 0" />
    </>
  ),
  autumn: (
    <>
      <path d="M0 12 V3" />
      <path d="M0 3 C-9 2 -14 -5 -13 -12 C-7 -9 -3 -10 0 -13 C3 -10 7 -9 13 -12 C14 -5 9 2 0 3 Z" />
      <path d="M20 -18 A6 6 0 1 0 26 -8 A4.6 4.6 0 1 1 20 -18 Z" />
    </>
  ),
  winter: (
    <>
      <path d="M0 -12 L3 -3 L12 0 L3 3 L0 12 L-3 3 L-12 0 L-3 -3 Z" />
      <path d="M20 -16 l1.2 3 l3 1.2 l-3 1.2 l-1.2 3 l-1.2 -3 l-3 -1.2 l3 -1.2 Z" />
    </>
  ),
};

const DOT = (x: number, y: number, r = 0.9) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="var(--sp-season-line)" stroke="none" />;

/** Hairline geometry per page (in a 170 × 88 box) and where the motif sits. */
const GEOMETRY: Record<HeaderPage, { center: [number, number]; wash: [string, string, string]; lines: ReactNode }> = {
  today: {
    center: [112, 44],
    wash: ['76% 42%', '58% 72%', '92% 22%'],
    lines: (
      <>
        <circle cx="112" cy="44" r="18" />
        <circle cx="112" cy="44" r="28" />
        <circle cx="112" cy="44" r="38" strokeDasharray="1 4" />
        {DOT(76, 18)}
        {DOT(156, 70)}
        {DOT(150, 12)}
      </>
    ),
  },
  subs: {
    center: [108, 46],
    wash: ['72% 50%', '54% 30%', '90% 78%'],
    lines: (
      <>
        <ellipse cx="108" cy="46" rx="46" ry="18" transform="rotate(-14 108 46)" />
        <ellipse cx="108" cy="46" rx="34" ry="30" transform="rotate(-14 108 46)" strokeDasharray="1 4" />
        {DOT(151, 35, 2.2)}
        {DOT(70, 70)}
        {DOT(156, 74)}
      </>
    ),
  },
  usage: {
    center: [112, 50],
    wash: ['80% 58%', '60% 36%', '94% 30%'],
    lines: (
      <>
        <path d="M80 70 A34 34 0 1 1 144 70" />
        <path d="M86 76 A42 42 0 1 1 138 76" strokeDasharray="1 4" />
        <path d="M84 52 l-4 -1 M90 32 l-3 -3 M112 22 v-4 M134 32 l3 -3 M140 52 l4 -1" />
        {DOT(158, 20)}
      </>
    ),
  },
  settings: {
    center: [112, 44],
    wash: ['74% 40%', '56% 70%', '90% 76%'],
    lines: (
      <>
        <path d="M70 26 h96 M70 44 h96 M70 62 h96" strokeDasharray="1 4" />
        <path d="M92 6 v76 M112 6 v76 M132 6 v76" strokeDasharray="1 4" />
        <rect x="100" y="32" width="24" height="24" transform="rotate(45 112 44)" />
        {DOT(152, 26)}
        {DOT(78, 72)}
      </>
    ),
  },
};

export function HeaderArt({ page }: { page: HeaderPage }) {
  const season = useSeason();
  const g = GEOMETRY[page];
  const style = {
    '--season-a': `var(--sp-${season}-wash-a)`,
    '--season-b': `var(--sp-${season}-wash-b)`,
    '--season-c': `var(--sp-${season}-wash-c)`,
    '--wa': g.wash[0],
    '--wb': g.wash[1],
    '--wc': g.wash[2],
  } as CSSProperties;
  return (
    <div aria-hidden data-season={season} data-page={page} className="season-art pointer-events-none absolute -top-4 -right-4 h-[92px] w-[66%]">
      <div className="season-wash absolute inset-0" style={style} />
      <div className="season-grain absolute inset-0" />
      <svg
        viewBox="0 0 170 88"
        fill="none"
        stroke="var(--sp-season-line)"
        strokeWidth={0.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="absolute top-1/2 right-3 h-[88px] w-[170px] -translate-y-1/2"
      >
        {g.lines}
        <g transform={`translate(${g.center[0]} ${g.center[1]})`} stroke={`var(--sp-${season}-accent)`} strokeWidth={1}>
          {MOTIF[season]}
        </g>
      </svg>
    </div>
  );
}
