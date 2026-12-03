import { addDays, currencyExponent, diffDays, parseLocalDate, weekdayIndex, type LocalDate, type SubscriptionCategory } from '@subpulse/core';
import type { ReactNode } from 'react';
import { Bot, Box, Code2, KeyRound, Server } from 'lucide-react';
import { brandOf } from '../lib/brands';
import { cx, fmtDate, fmtMoney } from '../lib/format';
import { BRAND_GLYPHS, type GlyphPath } from './brandGlyphs';

/* ---------- Amount: typographic money ---------- */

const AMOUNT_SIZE = {
  display: { int: 'text-[34px] leading-[40px] font-bold tracking-[-0.03em]', sym: 'text-[20px] font-semibold', frac: 'text-[20px] font-semibold' },
  title: { int: 'text-[22px] leading-7 font-semibold tracking-[-0.02em]', sym: 'text-[14px] font-medium', frac: 'text-[14px] font-medium' },
  body: { int: 'text-body font-semibold', sym: 'text-caption font-medium', frac: 'text-caption font-medium' },
} as const;

/**
 * Money with typographic hierarchy: the integer carries the weight, the currency
 * symbol and minor units step back. Display-only — values arrive as minor units.
 */
export function Amount({ minor, currency, size = 'body', className, muted }: { minor: number; currency: string; size?: keyof typeof AMOUNT_SIZE; className?: string; muted?: boolean }) {
  const exp = currencyExponent(currency);
  const parts = new Intl.NumberFormat('zh-CN', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: exp, maximumFractionDigits: exp }).formatToParts(minor / 10 ** exp);
  const st = AMOUNT_SIZE[size];
  return (
    <span className={cx('num inline-flex items-baseline whitespace-nowrap', muted ? 'text-fg-2' : 'text-fg', className)}>
      {parts.map((p, i) =>
        p.type === 'currency' ? (
          <span key={i} className={cx(st.sym, 'mr-[1px] text-fg-3')}>
            {p.value}
          </span>
        ) : p.type === 'decimal' || p.type === 'fraction' ? (
          <span key={i} className={cx(st.frac, 'text-fg-3')}>
            {p.value}
          </span>
        ) : (
          <span key={i} className={st.int}>
            {p.value}
          </span>
        ),
      )}
    </span>
  );
}

/** Micro-USD (usage estimates) shown with the same typography as money. */
export function UsdAmount({ micro, size = 'body', muted }: { micro: number; size?: keyof typeof AMOUNT_SIZE; muted?: boolean }) {
  return <Amount minor={Math.round(micro / 10_000)} currency="USD" size={size} muted={muted} />;
}

/**
 * Observed value vs. subscription fee on one scale: the fill is what was used,
 * the tick is what was paid. Past the tick means usage outran the fee.
 */
export function ValueBar({ observed, fee, dim }: { observed: number; fee: number | null; dim?: boolean }) {
  const scale = Math.max(1, observed, fee ?? 0);
  return (
    <div className="relative h-[6px] w-full rounded-full bg-subtle" aria-hidden>
      <div className={cx('absolute inset-y-0 left-0 rounded-full', dim ? 'bg-fg-3' : 'bg-fg')} style={{ width: `${(observed / scale) * 100}%` }} />
      {fee !== null && <div className="absolute -top-[3px] h-[12px] w-[2px] rounded-full bg-info" style={{ left: `calc(${(fee / scale) * 100}% - 1px)` }} />}
    </div>
  );
}

/* ---------- RingMeter: share left as a ring ---------- */

/**
 * A share left (0..1) as a ring that fills clockwise from 12 o'clock; `arc` colours it
 * (a text-* class). Used up: the whole track turns faint red. Unknown (null): a dashed
 * track and no arc at all — an old or guessed share is never drawn. The centre is the
 * caller's; with a `label` the ring is one image to assistive tech, else decorative.
 */
export function RingMeter({ value, size, stroke, arc, label, className, children }: { value: number | null; size: number; stroke: number; arc: string; label?: string; className?: string; children?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const mid = size / 2;
  const v = value === null ? null : Math.max(0, Math.min(1, value));
  return (
    <div className={cx('relative shrink-0', className)} style={{ width: size, height: size }} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden data-ring={v === null ? 'unknown' : v === 0 ? 'empty' : 'filled'}>
        {v === null ? (
          <circle cx={mid} cy={mid} r={r} fill="none" strokeWidth={Math.max(1, stroke - 2)} strokeDasharray="2 3" className="stroke-line-strong" />
        ) : (
          <circle cx={mid} cy={mid} r={r} fill="none" strokeWidth={stroke} className={v === 0 ? 'stroke-danger/30' : 'stroke-subtle'} />
        )}
        {v !== null && v > 0 && <circle cx={mid} cy={mid} r={r} fill="none" strokeWidth={stroke} strokeLinecap="round" stroke="currentColor" strokeDasharray={`${c * v} ${c}`} className={arc} />}
      </svg>
      <span className="absolute inset-0 flex items-center justify-center" aria-hidden>
        {children}
      </span>
    </div>
  );
}

/* ---------- DateTile: calendar-leaf date ---------- */

export function DateTile({ date, today, tone = 'neutral' }: { date: LocalDate; today: LocalDate; tone?: 'neutral' | 'warning' | 'danger' }) {
  const p = parseLocalDate(date);
  const isToday = date === today;
  return (
    <span
      className={cx(
        'flex h-[42px] w-[40px] shrink-0 flex-col items-center justify-center overflow-hidden rounded-[10px] border',
        isToday ? 'border-accent bg-accent text-on-accent' : 'border-line bg-surface',
        !isToday && tone === 'warning' && 'border-warn/40',
        !isToday && tone === 'danger' && 'border-danger/50',
      )}
      aria-label={fmtDate(date, today)}
    >
      <span
        className={cx(
          'text-[9px] leading-[11px] font-semibold tracking-wide',
          isToday ? 'opacity-70' : tone === 'warning' ? 'text-warn' : tone === 'danger' ? 'text-danger' : 'text-fg-3',
        )}
      >
        {p.month}月
      </span>
      <span className="num text-[17px] leading-[20px] font-semibold tracking-tight">{p.day}</span>
    </span>
  );
}

/* ---------- CategoryIcon ---------- */

const CATEGORY_ICON: Record<SubscriptionCategory, typeof Bot> = {
  chat: Bot,
  coding: Code2,
  api_credit: KeyRound,
  infra: Server,
  other: Box,
};

const ICON_TILE = { md: 'h-10 w-10 rounded-[11px]', sm: 'h-8 w-8 rounded-[9px]' } as const;
const ICON_GLYPH = { md: 18, sm: 16 } as const;

export function CategoryIcon({ category, dim, size = 'md' }: { category: SubscriptionCategory; dim?: boolean; size?: keyof typeof ICON_TILE }) {
  const Icon = CATEGORY_ICON[category];
  return (
    <span className={cx('inline-flex shrink-0 items-center justify-center border border-line bg-subtle/70', ICON_TILE[size], dim ? 'text-fg-3' : 'text-fg-2')} aria-hidden data-category={category}>
      <Icon size={ICON_GLYPH[size]} strokeWidth={1.7} />
    </span>
  );
}

/**
 * A subscription's icon: the service's own mark when its name names a major AI or developer
 * service (lib/brands), drawn in the same grey tile as the category icons; otherwise the
 * category icon. Decorative — the name is always written next to it.
 */
export function SubscriptionIcon({ name, category, dim, size = 'md' }: { name: string; category: SubscriptionCategory; dim?: boolean; size?: keyof typeof ICON_TILE }) {
  const brand = brandOf(name);
  if (!brand) return <CategoryIcon category={category} dim={dim} size={size} />;
  const px = ICON_GLYPH[size];
  return (
    <span className={cx('inline-flex shrink-0 items-center justify-center border border-line bg-subtle/70', ICON_TILE[size], dim ? 'text-fg-3' : 'text-fg-2')} aria-hidden data-brand={brand.key}>
      <svg width={px} height={px} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        {BRAND_GLYPHS[brand.key].map((p: GlyphPath, i) => (
          <path key={i} d={p.d} fillRule={p.evenOdd ? 'evenodd' : undefined} clipRule={p.evenOdd ? 'evenodd' : undefined} fillOpacity={p.opacity} />
        ))}
      </svg>
    </span>
  );
}

/* ---------- Cycle progress hairline ---------- */

/** Share of the current billing cycle gone (0..1) and whole days left until renewal; ≤ 3 days left is "soon". */
export function cycleProgress(prev: LocalDate, next: LocalDate, today: LocalDate): { frac: number; left: number; soon: boolean } {
  const total = Math.max(1, diffDays(prev, next));
  const done = Math.min(total, Math.max(0, diffDays(prev, today)));
  const left = total - done;
  return { frac: done / total, left, soon: left <= 3 };
}

/** How far through the current billing cycle we are; the hairline fills toward renewal. */
export function CycleProgress({ prev, next, today, className }: { prev: LocalDate; next: LocalDate; today: LocalDate; className?: string }) {
  const { frac, left } = cycleProgress(prev, next, today);
  return (
    <div className={cx('h-[2px] w-full overflow-hidden rounded-full bg-line', className)} title={`本期已过 ${Math.round(frac * 100)}%`}>
      <div className={cx('h-full rounded-full', left <= 3 ? 'bg-warn' : 'bg-fg-2')} style={{ width: `${frac * 100}%` }} />
    </div>
  );
}

/* ---------- This week / next week / later ---------- */

export interface BucketCharge {
  localDate: LocalDate;
  name: string;
  amountMinor: number;
  currency: string;
  /** Display-currency minor units, or null when no FX rate (never treated as 0). */
  convertedMinor: number | null;
}

interface Week {
  start: LocalDate;
  end: LocalDate;
  known: number;
  unconverted: Map<string, number>;
  names: string[];
  deadline: boolean;
}

/**
 * Three non-overlapping buckets that add up to the window total:
 * this week (today–Sunday), next week (Mon–Sun), and everything after it.
 */
function bucketByWeek(charges: BucketCharge[], today: LocalDate, days: number, deadlines: LocalDate[]): Week[] {
  const last = addDays(today, days);
  const thisSunday = addDays(today, 6 - weekdayIndex(today));
  const nextSunday = addDays(thisSunday, 7);
  const mk = (start: LocalDate, end: LocalDate): Week => ({ start, end, known: 0, unconverted: new Map(), names: [], deadline: false });
  const weeks: Week[] = [mk(today, thisSunday < last ? thisSunday : last)];
  if (addDays(thisSunday, 1) <= last) weeks.push(mk(addDays(thisSunday, 1), nextSunday < last ? nextSunday : last));
  if (addDays(nextSunday, 1) <= last) weeks.push(mk(addDays(nextSunday, 1), last));
  const find = (d: LocalDate) => weeks.find((w) => d >= w.start && d <= w.end);
  for (const c of charges) {
    const w = find(c.localDate);
    if (!w) continue;
    if (c.convertedMinor === null) w.unconverted.set(c.currency, (w.unconverted.get(c.currency) ?? 0) + c.amountMinor);
    else w.known += c.convertedMinor;
    if (!w.names.includes(c.name)) w.names.push(c.name);
  }
  for (const d of deadlines) {
    const w = find(d);
    if (w) w.deadline = true;
  }
  return weeks;
}

/**
 * Next 30 days as 本周 / 下周 / 之后: a readable amount per bucket plus a thin
 * proportion bar. Amounts without an FX rate sit beside the bar in their own
 * currency and never contribute to its length.
 */
export function WeeklyBuckets({
  charges,
  today,
  currency,
  days = 30,
  deadlines = [],
}: {
  charges: BucketCharge[];
  today: LocalDate;
  currency: string;
  days?: number;
  deadlines?: LocalDate[];
}) {
  const weeks = bucketByWeek(charges, today, days, deadlines);
  const max = Math.max(1, ...weeks.map((w) => w.known));
  return (
    <ol className="flex flex-col">
      {weeks.map((w, i) => {
        const label = i === 0 ? '本周' : i === 1 ? '下周' : '之后';
        const md = (d: LocalDate) => {
          const p = parseLocalDate(d);
          return `${p.month}/${p.day}`;
        };
        const sameMonth = parseLocalDate(w.start).month === parseLocalDate(w.end).month;
        const range = w.start === w.end ? md(w.start) : `${md(w.start)}–${sameMonth ? parseLocalDate(w.end).day : md(w.end)}`;
        const empty = w.known === 0 && w.unconverted.size === 0;
        return (
          <li key={w.start} className="grid grid-cols-[62px_minmax(0,1fr)_auto] items-center gap-x-3 py-[7px]">
            <div className="min-w-0">
              <p className={cx('flex items-center gap-1 text-caption whitespace-nowrap', i === 0 ? 'font-semibold text-fg' : 'text-fg-2')}>
                {label}
                {w.deadline && <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-warn" title="本周有取消截止日" />}
              </p>
              <p className="num text-[10px] leading-3 whitespace-nowrap text-fg-3">{range}</p>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                {w.known > 0 ? (
                  <span className="h-[6px] rounded-full bg-fg" style={{ width: `${Math.max(3, (w.known / max) * 100)}%`, opacity: i === 0 ? 1 : 0.45 }} />
                ) : (
                  <span className="h-px w-full bg-line" />
                )}
                {[...w.unconverted.entries()].map(([cur, minor]) => (
                  <span key={cur} className="num shrink-0 text-[10.5px] whitespace-nowrap text-warn" title="缺少汇率，未计入比例与合计">
                    +{fmtMoney(minor, cur, { compact: true })}
                  </span>
                ))}
              </div>
              {!empty && <p className="mt-1 truncate text-[10.5px] leading-3 text-fg-3">{w.names.join(' · ')}</p>}
            </div>
            <span className={cx('num text-right text-body', empty ? 'text-fg-3' : i === 0 ? 'font-semibold text-fg' : 'text-fg')}>
              {empty ? '—' : w.known > 0 ? fmtMoney(w.known, currency) : ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
