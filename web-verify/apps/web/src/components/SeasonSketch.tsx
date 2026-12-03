import type { Season } from '@subpulse/core';
import type { ReactNode } from 'react';
import { cx } from '../lib/format';
import { useSeason } from './HeaderArt';

/*
 * The original single-line season sketches (spring branch, summer sun over
 * waves, autumn leaves, winter pine), reused as a faint backdrop for the
 * About block at the end of Settings. Muted strokes follow light / dark; one
 * stroke per sketch takes the season's accent token. Decoration only.
 */

const ACCENT = (s: Season) => `var(--sp-${s}-accent)`;

const SKETCH: Record<Season, (accent: string) => ReactNode> = {
  spring: (a) => (
    <>
      <path d="M6 54 C40 50 70 36 104 14" strokeWidth="1.6" />
      <path d="M52 44 C56 36 62 32 70 31" strokeWidth="1.4" />
      <path d="M82 28 C84 20 90 16 97 16" strokeWidth="1.4" />
      <circle cx="70" cy="31" r="4.5" stroke={a} strokeWidth="1.6" />
      <circle cx="97" cy="16" r="4" strokeWidth="1.4" />
      <circle cx="40" cy="48" r="3.5" strokeWidth="1.4" />
      <path d="M118 22 l6 4 l6 -4" strokeWidth="1.4" />
      <path d="M130 36 l4 3 l4 -3" strokeWidth="1.2" />
    </>
  ),
  summer: (a) => (
    <>
      <circle cx="44" cy="24" r="10" stroke={a} strokeWidth="1.6" />
      <path d="M44 6 v5 M44 37 v5 M26 24 h5 M57 24 h5 M31 11 l3.5 3.5 M54 34 l3.5 3.5 M57 11 l-3.5 3.5 M34 34 l-3.5 3.5" strokeWidth="1.4" />
      <path d="M70 44 c8 -6 16 -6 24 0 s16 6 24 0 s16 -6 24 0" strokeWidth="1.6" />
      <path d="M8 54 c8 -6 16 -6 24 0 s16 6 24 0 s16 -6 24 0 s16 6 24 0" strokeWidth="1.4" />
    </>
  ),
  autumn: (a) => (
    <>
      <path d="M30 14 C44 14 52 26 46 40 C32 40 24 28 30 14 Z" stroke={a} strokeWidth="1.6" />
      <path d="M30 14 L46 40" stroke={a} strokeWidth="1.2" />
      <path d="M86 28 C96 26 104 34 100 46 C90 48 82 40 86 28 Z" strokeWidth="1.5" />
      <path d="M86 28 L100 46" strokeWidth="1.1" />
      <path d="M112 16 c8 2 14 0 22 -4" strokeWidth="1.3" />
      <path d="M58 52 c10 2 20 0 30 -4" strokeWidth="1.3" />
      <path d="M120 30 c6 1 10 0 16 -3" strokeWidth="1.1" />
    </>
  ),
  winter: (a) => (
    <>
      <path d="M40 8 L28 26 h7 L24 42 h9 L20 54 h40 L47 42 h9 L45 26 h7 Z" strokeWidth="1.5" />
      <path d="M40 54 v4" strokeWidth="1.5" />
      <path d="M6 58 h138" strokeWidth="1.3" />
      <path d="M92 14 v12 M86.8 17 l10.4 6 M97.2 17 l-10.4 6" stroke={a} strokeWidth="1.5" />
      <path d="M122 30 v9 M118.1 32.25 l7.8 4.5 M125.9 32.25 l-7.8 4.5" strokeWidth="1.2" />
      <path d="M74 36 v7 M71 37.75 l6 3.5 M77 37.75 l-6 3.5" strokeWidth="1.1" />
    </>
  ),
};

/** One season's sketch, pure (no app state). `muted` drops the accent stroke: all grey. */
export function SketchArt({ season, muted = false, className }: { season: Season; muted?: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 150 62"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-sketch={season}
      className={cx('text-fg-3', className)}
    >
      {SKETCH[season](muted ? 'currentColor' : ACCENT(season))}
    </svg>
  );
}

/** The current season's sketch (follows Settings → 头图季节 previews too). */
export function SeasonSketch({ className }: { className?: string }) {
  return <SketchArt season={useSeason()} className={className} />;
}
