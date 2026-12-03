import { addDays, diffDays, localDateInZone, parseLocalDate, seasonOf, weekdayIndex, type LocalDate, type MoneyAmount, type WidgetCharge, type WidgetQuota, type WidgetSnapshot } from '@subpulse/core';
import { Clock } from 'lucide-react';
import type { CSSProperties, JSX, ReactNode } from 'react';
import { cx, fmtDate, fmtInstant, fmtMoney, fmtRelativeDays, fmtSoon } from '../lib/format';
import type { QuotaLayout, WidgetSize, WidgetStyleKey } from '../lib/state';
import { useSeasonPreview } from './HeaderArt';
import { SketchArt } from './SeasonSketch';
import { RingMeter } from './visual';

export type { WidgetStyleKey };

/**
 * Home-screen widget designs (2×2 = 168pt, 2×4 = 352×168pt, sizes from design tokens).
 * Rules shared by every style:
 * - render ONLY the persisted snapshot — never live data;
 * - absolute dates + an "截至" time; stale snapshots say so and dim their data;
 * - money that could not be converted is shown in its own currency, never as 0.
 * The quota design also follows the widgets' 显示样式 (`settings.layouts.widgets`): bars or rings.
 */

type Size = 'compact' | 'small' | 'medium';
const SIZE_LABEL: Record<Size, string> = { compact: '2×1', small: '2×2', medium: '2×4' };
interface Props {
  snapshot: WidgetSnapshot;
  className?: string;
  /** Bars or rings, for the quota design's 2×2 and 2×4 (a display pref, not snapshot data). */
  quotaLayout?: QuotaLayout;
}

/* ---------------- shared pieces ---------------- */

const SIZE_STYLE: Record<Size, CSSProperties> = {
  compact: {
    width: 'var(--sp-widget-compact2x1-width)',
    height: 'var(--sp-widget-compact2x1-height)',
    borderRadius: 'var(--sp-widget-compact2x1-radius)',
    padding: 'var(--sp-widget-compact2x1-padding)',
  },
  small: {
    width: 'var(--sp-widget-small2x2-width)',
    height: 'var(--sp-widget-small2x2-height)',
    borderRadius: 'var(--sp-widget-small2x2-radius)',
    padding: 'var(--sp-widget-small2x2-padding)',
  },
  medium: {
    width: 'var(--sp-widget-medium2x4-width)',
    height: 'var(--sp-widget-medium2x4-height)',
    borderRadius: 'var(--sp-widget-medium2x4-radius)',
    padding: 'var(--sp-widget-medium2x4-padding)',
  },
};

const KIND_LABEL: Record<WidgetStyleKey, string> = { summary: '摘要', countdown: '续费倒计时', timeline: '扣款时间轴', ledger: '扣款构成', calendar: '扣款日历', quota: '套餐额度' };

/** The picture is one image to assistive tech; its name carries what the widget says in words. */
function Shell({ size, kind, s, children, className }: { size: Size; kind: WidgetStyleKey; s: WidgetSnapshot; children: ReactNode; className?: string }) {
  return (
    <div
      role="img"
      aria-label={`${KIND_LABEL[kind]}（${SIZE_LABEL[size]} 小组件预览）：${widgetSpeech(kind, size, s)}`}
      className={cx('relative flex shrink-0 overflow-hidden border border-line bg-surface text-fg shadow-widget select-none', className)}
      style={SIZE_STYLE[size]}
    >
      {children}
    </div>
  );
}

function StalePill() {
  return <span className="shrink-0 rounded-full bg-warn-bg px-1.5 text-[9px] leading-[14px] font-semibold text-warn">已过期</span>;
}

function Eyebrow({ children, s }: { children: ReactNode; s: WidgetSnapshot }) {
  return (
    <div className="flex h-[14px] items-center justify-between gap-2">
      <span className="truncate text-[10px] leading-[14px] font-semibold tracking-[0.04em] text-fg-2">{children}</span>
      {s.stale && <StalePill />}
    </div>
  );
}

function AsOf({ s, compact }: { s: WidgetSnapshot; compact?: boolean }) {
  return (
    <span className={cx('num inline-flex items-center gap-1 text-[9.5px] leading-3 whitespace-nowrap', s.stale ? 'text-warn' : 'text-fg-3')}>
      <Clock size={9} aria-hidden />
      {compact ? '' : '截至 '}
      {fmtInstant(s.asOfUtc, s.displayZone)}
    </span>
  );
}

const dayOf = (s: WidgetSnapshot): LocalDate => localDateInZone(s.asOfUtc, s.displayZone);
/** Currencies without a rate, from the full projection (older snapshots: from the capped list). */
const missingOf = (s: WidgetSnapshot): Set<string> =>
  new Set(s.missingCurrencies ?? (s.upcomingCharges ?? []).filter((c) => c.convertedMinor === null).map((c) => c.currency));
const chargesOf = (s: WidgetSnapshot): WidgetCharge[] => s.upcomingCharges ?? [];

function headline(s: WidgetSnapshot): { main: string; note: string | null } {
  if (s.upcoming30dTotals.length === 0) return { main: '—', note: '30 天内无扣款' };
  if (s.convertedTotal?.complete) return { main: fmtMoney(s.convertedTotal.amountMinor, s.convertedTotal.currency, { compact: true }), note: null };
  // Partial: lead with what could be converted, list the rest in its own currency.
  const missing = missingOf(s);
  if (s.convertedTotal && s.convertedTotal.amountMinor > 0 && missing.size > 0) {
    const rest = s.upcoming30dTotals.filter((t) => missing.has(t.currency));
    return {
      main: fmtMoney(s.convertedTotal.amountMinor, s.convertedTotal.currency, { compact: true }),
      note: `+ ${rest.map((t) => fmtMoney(t.amountMinor, t.currency, { compact: true })).join(' + ')} 未合计`,
    };
  }
  const [first, ...rest] = s.upcoming30dTotals;
  return {
    main: fmtMoney(first!.amountMinor, first!.currency, { compact: true }),
    note: rest.length ? `+ ${rest.map((t) => fmtMoney(t.amountMinor, t.currency, { compact: true })).join(' + ')} 未合计` : null,
  };
}

/** Grey ramp for monochrome data marks: strongest first. */
const RAMP = [1, 0.62, 0.42, 0.28, 0.18];

/**
 * A faint grey season sketch for the few layouts with fixed empty space
 * (summary 2×2 / 2×4, countdown 2×4). The season comes from the snapshot's own
 * date and zone, like everything else on a widget (a design preview of another
 * season still wins); it dims with stale data.
 */
function WidgetSketch({ s, className }: { s: WidgetSnapshot; className: string }) {
  const season = useSeasonPreview() ?? seasonOf(dayOf(s), s.displayZone);
  return <SketchArt season={season} muted className={cx('pointer-events-none absolute', s.stale ? 'opacity-15' : 'opacity-35', className)} />;
}


/* ---------------- 1. Summary (original) ---------------- */

export function WidgetSmall({ snapshot: s, className }: Props) {
  const h = headline(s);
  const today = dayOf(s);
  return (
    <Shell size="small" kind="summary" s={s} className={cx('flex-col justify-between', className)}>
      <WidgetSketch s={s} className="right-[12px] bottom-[48px] w-[60px]" />
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold">30 天预计</span>
        {s.stale ? (
          <StalePill />
        ) : (
          s.pendingDecisionsCount > 0 && (
            <span className="num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warn-bg px-1 text-[10px] font-semibold text-warn">{s.pendingDecisionsCount}</span>
          )
        )}
      </div>
      <div className={cx(s.stale && 'opacity-45')}>
        <div className="num truncate text-[24px] leading-7 font-bold tracking-tight">{h.main}</div>
        {h.note && <div className="num truncate text-[10px] leading-3 text-warn">{h.note}</div>}
      </div>
      <div className="flex flex-col gap-1">
        {s.nextDueLocalDate ? (
          <div className="truncate text-[11px] leading-4 text-fg-2">
            <span className="num font-medium text-fg">{fmtDate(s.nextDueLocalDate, today)}</span> {s.nextDueName}
          </div>
        ) : (
          <div className="text-[11px] text-fg-3">暂无续费</div>
        )}
        <AsOf s={s} />
      </div>
    </Shell>
  );
}

export function WidgetCompact({ snapshot: s, className }: Props) {
  const h = headline(s);
  const today = dayOf(s);
  return (
    <Shell size="compact" kind="summary" s={s} className={cx('flex-col justify-between', className)}>
      <div className="flex h-[14px] items-center justify-between gap-2">
        <span className="text-[10px] leading-[14px] font-semibold tracking-[0.04em] text-fg-2">30 天预计</span>
        {s.stale ? (
          <StalePill />
        ) : (
          s.pendingDecisionsCount > 0 && <span className="num text-[10px] leading-[14px] font-semibold text-warn">{s.pendingDecisionsCount} 项待决定</span>
        )}
      </div>
      <div className={cx('num truncate text-[20px] leading-6 font-bold tracking-tight', s.stale && 'opacity-45')}>{h.main}</div>
      {h.note ? (
        <div className="num truncate text-[10px] leading-[13px] text-warn">{h.note}</div>
      ) : (
        <div className="truncate text-[10px] leading-[13px] text-fg-2">
          {s.nextDueLocalDate ? (
            <>
              下一笔 <span className="num font-medium text-fg">{fmtDate(s.nextDueLocalDate, today)}</span> {s.nextDueName}
            </>
          ) : (
            <span className="text-fg-3">暂无续费</span>
          )}
        </div>
      )}
    </Shell>
  );
}

export function WidgetMedium({ snapshot: s, className }: Props) {
  const h = headline(s);
  const today = dayOf(s);
  return (
    <Shell size="medium" kind="summary" s={s} className={className}>
      <WidgetSketch s={s} className="bottom-[14px] left-[132px] w-[66px]" />
      <div className="flex min-w-0 flex-1 flex-col justify-between pr-3">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold">未来 30 天预计扣款</span>
          {s.stale && <StalePill />}
        </div>
        <div className={cx(s.stale && 'opacity-45')}>
          <div className="num text-[26px] leading-8 font-bold tracking-tight">{h.main}</div>
          {h.note ? (
            <div className="num truncate text-[10px] text-warn">{h.note}</div>
          ) : (
            s.convertedTotal?.complete && <div className="text-[10px] text-fg-3">已按手动汇率折算</div>
          )}
        </div>
        <AsOf s={s} />
      </div>
      <div className="flex w-[132px] shrink-0 flex-col justify-between border-l border-line pl-3">
        <div>
          <div className="text-[10px] text-fg-3">下一笔</div>
          {s.nextDueLocalDate ? (
            <>
              <div className="num text-[15px] leading-5 font-semibold">{fmtDate(s.nextDueLocalDate, today)}</div>
              <div className="truncate text-[11px] text-fg-2">{s.nextDueName}</div>
            </>
          ) : (
            <div className="text-[11px] text-fg-3">暂无</div>
          )}
        </div>
        <div>
          <div className="text-[10px] text-fg-3">待决定</div>
          <div className={cx('num text-[15px] leading-5 font-semibold', s.pendingDecisionsCount > 0 ? 'text-warn' : 'text-fg')}>{s.pendingDecisionsCount} 项</div>
        </div>
      </div>
    </Shell>
  );
}

/* ---------------- 2. Renewal countdown ---------------- */

interface NextRenewal {
  name: string;
  date: LocalDate;
  /** Days from the snapshot's display-zone day (charges in a snapshot are never in the past). */
  days: number;
  /** In the charge's own currency; null for older snapshots without the charge list. */
  amount: string | null;
  /** Charges on that same day, this one included. */
  sameDay: number;
}

/** The first charge in the snapshot (falls back to `nextDue*` when the list is absent). */
function nextRenewal(s: WidgetSnapshot): NextRenewal | null {
  const charges = chargesOf(s);
  const first = charges[0];
  const date = first?.localDate ?? s.nextDueLocalDate ?? null;
  if (!date) return null;
  return {
    name: first?.name ?? s.nextDueName ?? '',
    date,
    days: Math.max(0, diffDays(dayOf(s), date)),
    amount: first ? fmtMoney(first.amountMinor, first.currency, { compact: true }) : null,
    sameDay: Math.max(1, charges.filter((c) => c.localDate === date).length),
  };
}

function renewalLine(s: WidgetSnapshot, n: NextRenewal | null): string {
  if (!n) return '30 天内无续费';
  return [fmtDate(n.date, dayOf(s)), n.amount].filter(Boolean).join(' · ');
}

function Ring({ s, n, size, stroke }: { s: WidgetSnapshot; n: NextRenewal | null; size: number; stroke: number }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const days = n?.days ?? 0;
  // The arc is the time left out of the 30-day window; it drains as the renewal nears.
  const frac = !n ? 0 : Math.max(0.02, Math.min(1, days / 30));
  // Calm by default: a renewal is routine. Only the day of the charge stands out.
  const tone = !n ? 'text-fg-3' : days === 0 ? 'text-warn' : 'text-fg';
  const mid = size / 2;
  const big = size > 90 ? 'text-[34px]' : size > 60 ? 'text-[26px]' : 'text-[17px]';
  const word = size > 90 ? 'text-[22px]' : size > 60 ? 'text-[17px]' : 'text-[12px]';
  const sub = size > 60 ? 'mt-0.5 text-[9.5px] leading-3' : 'text-[8px] leading-[10px]';
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={cx(tone, s.stale && 'opacity-45')} aria-hidden>
        <circle cx={mid} cy={mid} r={r} fill="none" stroke="var(--sp-bg-subtle)" strokeWidth={stroke} />
        {/* 30 hairline day ticks inside the track; weekly ticks are longer */}
        {Array.from({ length: 30 }, (_, i) => {
          const a = (i / 30) * 2 * Math.PI - Math.PI / 2;
          const r1 = r - stroke / 2 - 2.5;
          const r2 = r1 - (i % 7 === 0 ? 3.5 : 1.8);
          return (
            <line
              key={i}
              x1={mid + r1 * Math.cos(a)}
              y1={mid + r1 * Math.sin(a)}
              x2={mid + r2 * Math.cos(a)}
              y2={mid + r2 * Math.sin(a)}
              stroke="var(--sp-border-strong)"
              strokeWidth={0.8}
            />
          );
        })}
        <circle
          cx={mid}
          cy={mid}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * frac} ${c}`}
          transform={`rotate(-90 ${mid} ${mid})`}
        />
      </svg>
      <div className={cx('absolute inset-0 flex flex-col items-center justify-center', s.stale && 'opacity-45')}>
        {!n ? (
          <span className={cx('num leading-none font-bold text-fg-3', big)}>—</span>
        ) : days === 0 ? (
          <>
            <span className={cx('leading-none font-bold tracking-tight', tone, word)}>今天</span>
            <span className={cx('font-medium text-fg-3', sub)}>扣款</span>
          </>
        ) : (
          <>
            <span className={cx('num leading-none font-bold tracking-tight', tone, big)}>{days}</span>
            <span className={cx('font-medium text-fg-3', sub)}>天</span>
          </>
        )}
      </div>
    </div>
  );
}

/** "等 2 笔" when other charges land the same day (layouts without a list). */
function SameDay({ n }: { n: NextRenewal | null }) {
  return n && n.sameDay > 1 ? <span className="ml-1 text-[10px] font-medium text-fg-3">等 {n.sameDay} 笔</span> : null;
}

export function CountdownSmall({ snapshot: s, className }: Props) {
  const n = nextRenewal(s);
  return (
    <Shell size="small" kind="countdown" s={s} className={cx('flex-col items-center justify-between', className)}>
      <div className="w-full">
        <Eyebrow s={s}>下一次续费</Eyebrow>
      </div>
      <Ring s={s} n={n} size={64} stroke={5} />
      <div className={cx('flex w-full flex-col items-center gap-0.5 text-center', s.stale && 'opacity-45')}>
        <span className="flex w-full min-w-0 items-baseline justify-center text-[12px] leading-4 font-semibold">
          <span className="truncate">{n?.name ?? '暂无续费'}</span>
          <SameDay n={n} />
        </span>
        <span className="num text-[10px] leading-3 text-fg-2">{renewalLine(s, n)}</span>
      </div>
      <AsOf s={s} compact />
    </Shell>
  );
}

export function CountdownCompact({ snapshot: s, className }: Props) {
  const n = nextRenewal(s);
  return (
    <Shell size="compact" kind="countdown" s={s} className={cx('items-center gap-2.5', className)}>
      <Ring s={s} n={n} size={54} stroke={4} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Eyebrow s={s}>下一次续费</Eyebrow>
        <span className={cx('flex min-w-0 items-baseline text-[13px] leading-[17px] font-semibold', s.stale && 'opacity-45')}>
          <span className="truncate">{n?.name ?? '暂无续费'}</span>
          <SameDay n={n} />
        </span>
        <span className="num truncate text-[10px] leading-[13px] text-fg-2">{renewalLine(s, n)}</span>
      </div>
    </Shell>
  );
}

export function CountdownMedium({ snapshot: s, className }: Props) {
  const n = nextRenewal(s);
  const today = dayOf(s);
  // The next two charges after it (same-day ones included), so nothing hides behind the ring.
  const after = chargesOf(s).slice(1, 3);
  return (
    <Shell size="medium" kind="countdown" s={s} className={cx('items-center gap-4', className)}>
      <WidgetSketch s={s} className="right-[14px] bottom-[12px] w-[60px]" />
      <Ring s={s} n={n} size={112} stroke={6} />
      <div className="flex h-full min-w-0 flex-1 flex-col justify-between">
        <Eyebrow s={s}>下一次续费</Eyebrow>
        <div className={cx(s.stale && 'opacity-45')}>
          <div className="truncate text-[18px] leading-6 font-semibold tracking-tight">{n?.name ?? '暂无续费'}</div>
          <div className="num text-[12px] leading-4 text-fg-2">{renewalLine(s, n)}</div>
        </div>
        {after.length > 0 && (
          <ul aria-label="之后的扣款" className={cx('flex flex-col gap-[3px]', s.stale && 'opacity-45')}>
            {after.map((c, i) => (
              <li key={i} className="flex min-w-0 items-baseline gap-2 text-[10.5px] leading-[13px] text-fg-2">
                <span className="num w-[44px] shrink-0 text-fg-3">{fmtDate(c.localDate, today)}</span>
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                <span className="num shrink-0">{fmtMoney(c.amountMinor, c.currency, { compact: true })}</span>
              </li>
            ))}
          </ul>
        )}
        <AsOf s={s} />
      </div>
    </Shell>
  );
}

/* ---------------- 3. Timeline ---------------- */

export function TimelineSmall({ snapshot: s, className }: Props) {
  const today = dayOf(s);
  const list = chargesOf(s).slice(0, 3);
  return (
    <Shell size="small" kind="timeline" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>接下来</Eyebrow>
      <ol className={cx('relative flex flex-1 flex-col justify-center gap-[6px] pl-3.5', s.stale && 'opacity-45')}>
        {list.length > 1 && <span className="absolute top-[12px] bottom-[18px] left-[3px] w-px bg-line-strong" aria-hidden />}
        {list.length === 0 && <li className="text-[11px] text-fg-3">30 天内无扣款</li>}
        {list.map((c, i) => (
          <li key={`${c.name}-${c.localDate}`} className="relative">
            <span
              className={cx('absolute top-[4px] -left-[14px] h-[7px] w-[7px] rounded-full border', i === 0 ? 'border-fg bg-fg' : 'border-fg-3 bg-surface')}
              aria-hidden
            />
            <div className="flex items-baseline justify-between gap-1.5">
              <span className="num shrink-0 text-[10px] leading-[14px] font-semibold">{fmtDate(c.localDate, today)}</span>
              <span className="num truncate text-[10px] leading-[14px] text-fg-2">{fmtMoney(c.amountMinor, c.currency, { compact: true })}</span>
            </div>
            <div className="truncate text-[10.5px] leading-[13px] text-fg-2">{c.name}</div>
          </li>
        ))}
      </ol>
      <AsOf s={s} compact />
    </Shell>
  );
}

export function TimelineCompact({ snapshot: s, className }: Props) {
  const today = dayOf(s);
  const h = headline(s);
  const W = 142; // 168 − 2×12 padding − 2×1 border
  const x = (date: LocalDate) => Math.max(3, Math.min(W - 3, 3 + (diffDays(today, date) / 30) * (W - 6)));
  const decision = s.nextDecision && s.nextDecision.daysLeft >= 0 && s.nextDecision.daysLeft <= 30 ? s.nextDecision : null;
  const days = [...new Set(chargesOf(s).map((c) => c.localDate))];
  return (
    <Shell size="compact" kind="timeline" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>未来 30 天</Eyebrow>
      <div className={cx('flex min-w-0 items-baseline gap-1.5', s.stale && 'opacity-45')}>
        <span className="num shrink-0 text-[16px] leading-5 font-bold tracking-tight">{h.main}</span>
        {h.note && <span className="num truncate text-[9.5px] text-warn">{h.note}</span>}
      </div>
      <svg width={W} height={14} viewBox={`0 0 ${W} 14`} className={cx('overflow-visible', s.stale && 'opacity-45')} aria-hidden>
        <line x1={3} x2={W - 3} y1={6} y2={6} stroke="var(--sp-border-strong)" strokeWidth={1} />
        <line x1={3} x2={3} y1={1} y2={11} stroke="var(--sp-text-primary)" strokeWidth={1.5} />
        {days.map((d, i) =>
          i === 0 ? (
            <circle key={d} cx={x(d)} cy={6} r={3.2} fill="var(--sp-text-primary)" />
          ) : (
            <circle key={d} cx={x(d)} cy={6} r={2.6} fill="var(--sp-bg-surface)" stroke="var(--sp-text-secondary)" strokeWidth={1.1} />
          ),
        )}
        {decision && <path d={`M ${x(decision.targetLocalDate)} 10 l -3.5 5 h 7 z`} fill="var(--sp-status-warning)" />}
      </svg>
    </Shell>
  );
}

export function TimelineMedium({ snapshot: s, className }: Props) {
  const today = dayOf(s);
  const list = chargesOf(s);
  const h = headline(s);
  const W = 318;
  const axisY = 44;
  const x = (date: LocalDate) => Math.max(4, Math.min(W - 4, 4 + (diffDays(today, date) / 30) * (W - 8)));
  const decision = s.nextDecision && s.nextDecision.daysLeft >= 0 && s.nextDecision.daysLeft <= 30 ? s.nextDecision : null;
  const levels = new Map<string, number>();
  const dots = list.map((c) => {
    const level = levels.get(c.localDate) ?? 0;
    levels.set(c.localDate, level + 1);
    return { c, cx: x(c.localDate), cy: axisY - 7 - level * 9 };
  });
  const first = dots[0];
  const anchor = !first ? 'middle' : first.cx < 90 ? 'start' : first.cx > W - 90 ? 'end' : 'middle';
  const firstTop = first ? axisY - 7 - ((levels.get(first.c.localDate) ?? 1) - 1) * 9 : axisY;

  return (
    <Shell size="medium" kind="timeline" s={s} className={cx('flex-col justify-between', className)}>
      <div className="flex items-start justify-between gap-2">
        <Eyebrow s={s}>未来 30 天</Eyebrow>
        <span className={cx('num truncate text-[13px] leading-[14px] font-semibold', s.stale && 'opacity-45')}>
          {h.main}
          {h.note && <span className="ml-1 text-[9.5px] font-normal text-warn">{h.note}</span>}
        </span>
      </div>
      <svg width={W} height={72} viewBox={`0 0 ${W} 72`} className={cx('overflow-visible', s.stale && 'opacity-45')} aria-hidden>
        {Array.from({ length: 31 }, (_, i) => {
          const tx = 4 + (i / 30) * (W - 8);
          const monday = weekdayIndex(addDays(today, i)) === 0;
          return <line key={i} x1={tx} x2={tx} y1={axisY} y2={axisY + (monday ? 6 : 3)} stroke="var(--sp-border-strong)" strokeWidth={monday ? 1 : 0.7} />;
        })}
        <line x1={4} x2={W - 4} y1={axisY} y2={axisY} stroke="var(--sp-border-strong)" strokeWidth={1} />
        <line x1={4} x2={4} y1={axisY - 12} y2={axisY + 8} stroke="var(--sp-text-primary)" strokeWidth={1.5} />
        {decision && (
          <path d={`M ${x(decision.targetLocalDate)} ${axisY + 8} l -4 6 h 8 z`} fill="var(--sp-status-warning)">
            <title>{decision.name}</title>
          </path>
        )}
        {dots.map(({ c, cx: px, cy }, i) =>
          i === 0 ? (
            <circle key={`${c.name}-${c.localDate}`} cx={px} cy={cy} r={4} fill="var(--sp-text-primary)" />
          ) : (
            <circle key={`${c.name}-${c.localDate}`} cx={px} cy={cy} r={3.2} fill="var(--sp-bg-surface)" stroke="var(--sp-text-secondary)" strokeWidth={1.2} />
          ),
        )}
        {first && (
          <text x={first.cx} y={firstTop - 9} textAnchor={anchor} fontSize={10.5} fontWeight={600} fill="var(--sp-text-primary)" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {fmtDate(first.c.localDate, today)} {first.c.name} · {fmtMoney(first.c.amountMinor, first.c.currency, { compact: true })}
          </text>
        )}
        <text x={4} y={axisY + 22} fontSize={9.5} fill="var(--sp-text-muted)">
          今天
        </text>
        <text x={W / 2} y={axisY + 22} textAnchor="middle" fontSize={9.5} fill="var(--sp-text-muted)" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {fmtDate(addDays(today, 15), today)}
        </text>
        <text x={W - 4} y={axisY + 22} textAnchor="end" fontSize={9.5} fill="var(--sp-text-muted)" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {fmtDate(addDays(today, 30), today)}
        </text>
      </svg>
      <div className="flex items-center justify-between">
        <AsOf s={s} />
        <span className="num text-[9.5px] text-fg-3">
          {list.length} 笔{decision ? ' · ▲ 取消截止' : ''}
        </span>
      </div>
    </Shell>
  );
}

/* ---------------- 4. Ledger (composition bar) ---------------- */

interface Slice {
  name: string;
  minor: number;
}

function ledger(s: WidgetSnapshot): { slices: Slice[]; unconverted: MoneyAmount[]; total: number; currency: string | null } {
  const currency = s.convertedTotal?.currency ?? null;
  let slices: Slice[];
  if (s.composition) {
    slices = s.composition.map((c) => ({ name: c.name, minor: c.convertedMinor }));
  } else {
    const by = new Map<string, number>();
    for (const c of chargesOf(s)) if (c.convertedMinor !== null) by.set(c.name, (by.get(c.name) ?? 0) + c.convertedMinor);
    slices = [...by.entries()].map(([name, minor]) => ({ name, minor })).sort((a, b) => b.minor - a.minor);
  }
  const missing = missingOf(s);
  const unconverted = s.upcoming30dTotals.filter((t) => missing.has(t.currency));
  // The headline is the snapshot's converted total (full window), never a sum of a capped list.
  return { slices, unconverted, total: s.convertedTotal?.amountMinor ?? slices.reduce((a, b) => a + b.minor, 0), currency };
}

function CompositionBar({ slices, total, height }: { slices: Slice[]; total: number; height: number }) {
  if (total <= 0) return <div className="w-full rounded-full bg-subtle" style={{ height }} />;
  const head = slices.slice(0, RAMP.length - 1);
  const tail = slices.slice(RAMP.length - 1).reduce((a, b) => a + b.minor, 0);
  const parts = tail > 0 ? [...head, { name: '其他', minor: tail }] : head;
  return (
    <div className="flex w-full gap-[2px]" style={{ height }}>
      {parts.map((p, i) => (
        <div
          key={p.name}
          className="h-full bg-fg first:rounded-l-[3px] last:rounded-r-[3px]"
          style={{ flexGrow: p.minor, flexBasis: 0, minWidth: 3, opacity: RAMP[i] }}
          title={p.name}
        />
      ))}
    </div>
  );
}

function LegendRow({ slice, i, currency }: { slice: Slice; i: number; currency: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] leading-[14px]">
      <span className="h-[7px] w-[7px] shrink-0 rounded-[2px] bg-fg" style={{ opacity: RAMP[Math.min(i, RAMP.length - 1)] }} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-fg-2">{slice.name}</span>
      <span className="num shrink-0 font-medium">{fmtMoney(slice.minor, currency, { compact: true })}</span>
    </div>
  );
}

export function LedgerSmall({ snapshot: s, className }: Props) {
  const { slices, unconverted, total, currency } = ledger(s);
  return (
    <Shell size="small" kind="ledger" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>30 天构成</Eyebrow>
      <div className={cx('flex flex-col gap-2', s.stale && 'opacity-45')}>
        <div className="num truncate text-[22px] leading-7 font-bold tracking-tight">{currency ? fmtMoney(total, currency, { compact: true }) : '—'}</div>
        <CompositionBar slices={slices} total={total} height={8} />
        <div className="flex flex-col gap-0.5">{currency && slices.slice(0, 2).map((sl, i) => <LegendRow key={sl.name} slice={sl} i={i} currency={currency} />)}</div>
      </div>
      {unconverted.length > 0 ? (
        <span className="num truncate text-[9.5px] leading-3 text-warn">{unconverted.map((t) => fmtMoney(t.amountMinor, t.currency, { compact: true })).join(' + ')} 缺汇率，未计入</span>
      ) : (
        <AsOf s={s} compact />
      )}
    </Shell>
  );
}

export function LedgerCompact({ snapshot: s, className }: Props) {
  const { slices, unconverted, total, currency } = ledger(s);
  return (
    <Shell size="compact" kind="ledger" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>30 天构成</Eyebrow>
      <div className={cx('flex min-w-0 items-baseline justify-between gap-2', s.stale && 'opacity-45')}>
        <span className="num shrink-0 text-[16px] leading-5 font-bold tracking-tight">{currency ? fmtMoney(total, currency, { compact: true }) : '—'}</span>
        {unconverted.length > 0 ? (
          <span className="num min-w-0 truncate text-[9.5px] text-warn">+{unconverted.map((t) => fmtMoney(t.amountMinor, t.currency, { compact: true })).join(' + ')} 未计入</span>
        ) : (
          slices[0] && <span className="min-w-0 truncate text-[9.5px] text-fg-3">{slices[0].name} 最多</span>
        )}
      </div>
      <div className={cx(s.stale && 'opacity-45')}>
        <CompositionBar slices={slices} total={total} height={7} />
      </div>
    </Shell>
  );
}

export function LedgerMedium({ snapshot: s, className }: Props) {
  const { slices, unconverted, total, currency } = ledger(s);
  return (
    <Shell size="medium" kind="ledger" s={s} className={cx('flex-col justify-between', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Eyebrow s={s}>未来 30 天构成</Eyebrow>
          <div className={cx('num mt-1 text-[24px] leading-7 font-bold tracking-tight', s.stale && 'opacity-45')}>{currency ? fmtMoney(total, currency, { compact: true }) : '—'}</div>
        </div>
        {unconverted.length > 0 && (
          <span className="num mt-[18px] max-w-[150px] shrink-0 truncate rounded-[6px] bg-warn-bg px-1.5 py-0.5 text-[9.5px] text-warn">
            另 {unconverted.map((t) => fmtMoney(t.amountMinor, t.currency, { compact: true })).join(' ')} 未折算
          </span>
        )}
      </div>
      <div className={cx('flex flex-col gap-2', s.stale && 'opacity-45')}>
        <CompositionBar slices={slices} total={total} height={10} />
        <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">{currency && slices.slice(0, 4).map((sl, i) => <LegendRow key={sl.name} slice={sl} i={i} currency={currency} />)}</div>
      </div>
      <AsOf s={s} />
    </Shell>
  );
}

/* ---------------- 5. Calendar ---------------- */

const WEEKDAY_LETTERS = ['一', '二', '三', '四', '五', '六', '日'];

function MonthGrid({ s, cell }: { s: WidgetSnapshot; cell: number }) {
  const today = dayOf(s);
  const start = addDays(today, -weekdayIndex(today)); // Monday of this week
  const chargeDays = new Set(chargesOf(s).map((c) => c.localDate));
  const deadline = s.nextDecision?.kind === 'cancel_by' ? s.nextDecision.targetLocalDate : null;
  return (
    <div className={cx('grid grid-cols-7', s.stale && 'opacity-45')} style={{ width: cell * 7 }}>
      {WEEKDAY_LETTERS.map((w) => (
        <span key={w} className="text-center text-[8.5px] leading-[12px] text-fg-3">
          {w}
        </span>
      ))}
      {Array.from({ length: 35 }, (_, i) => {
        const date = addDays(start, i);
        const { day } = parseLocalDate(date);
        const past = date < today;
        const isToday = date === today;
        const isDeadline = date === deadline;
        return (
          <div key={date} className="flex flex-col items-center" style={{ height: 19 }}>
            <span
              className={cx(
                'num flex h-[15px] w-[15px] items-center justify-center rounded-full text-[9px] leading-none',
                isToday ? 'bg-fg font-semibold text-surface' : past ? 'text-fg-3 opacity-50' : 'text-fg',
                isDeadline && !isToday && 'ring-1 ring-warn',
                day === 1 && !isToday && 'font-bold',
              )}
            >
              {day}
            </span>
            {chargeDays.has(date) && <span className={cx('mt-[1px] h-[3px] w-[3px] rounded-full', isDeadline ? 'bg-warn' : 'bg-fg')} aria-hidden />}
          </div>
        );
      })}
    </div>
  );
}

function monthLabel(s: WidgetSnapshot): string {
  const today = dayOf(s);
  const a = parseLocalDate(addDays(today, -weekdayIndex(today))).month;
  const b = parseLocalDate(addDays(today, 34 - weekdayIndex(today))).month;
  return a === b ? `${a}月` : `${a}月 – ${b}月`;
}

export function CalendarSmall({ snapshot: s, className }: Props) {
  return (
    <Shell size="small" kind="calendar" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>{monthLabel(s)}</Eyebrow>
      <MonthGrid s={s} cell={20} />
      <AsOf s={s} compact />
    </Shell>
  );
}

export function CalendarCompact({ snapshot: s, className }: Props) {
  const today = dayOf(s);
  const chargeDays = new Set(chargesOf(s).map((c) => c.localDate));
  const deadline = s.nextDecision?.kind === 'cancel_by' ? s.nextDecision.targetLocalDate : null;
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const count = chargesOf(s).filter((c) => c.localDate <= week[6]!).length;
  return (
    <Shell size="compact" kind="calendar" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>{count > 0 ? `7 天内 ${count} 笔扣款` : '7 天内无扣款'}</Eyebrow>
      <div className={cx('grid grid-cols-7', s.stale && 'opacity-45')}>
        {week.map((date) => {
          const isToday = date === today;
          const isDeadline = date === deadline;
          return (
            <div key={date} className="flex flex-col items-center">
              <span className="text-[8.5px] leading-[11px] text-fg-3">{WEEKDAY_LETTERS[weekdayIndex(date)]}</span>
              <span
                className={cx(
                  'num mt-[2px] flex h-[17px] w-[17px] items-center justify-center rounded-full text-[10px] leading-none',
                  isToday ? 'bg-fg font-semibold text-surface' : 'text-fg',
                  isDeadline && !isToday && 'ring-1 ring-warn',
                )}
              >
                {parseLocalDate(date).day}
              </span>
              <span className={cx('mt-[2px] h-[3px] w-[3px] rounded-full', chargeDays.has(date) ? (isDeadline ? 'bg-warn' : 'bg-fg') : 'bg-transparent')} aria-hidden />
            </div>
          );
        })}
      </div>
    </Shell>
  );
}

export function CalendarMedium({ snapshot: s, className }: Props) {
  const today = dayOf(s);
  const list = chargesOf(s).slice(0, 5);
  return (
    <Shell size="medium" kind="calendar" s={s} className={cx('gap-4', className)}>
      <div className="flex flex-col justify-between">
        <Eyebrow s={s}>{monthLabel(s)}</Eyebrow>
        <MonthGrid s={s} cell={20} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-between border-l border-line pl-4">
        <span className="text-[10px] leading-[14px] font-semibold tracking-[0.04em] text-fg-2">即将扣款</span>
        <ul className={cx('flex flex-col gap-[4px]', s.stale && 'opacity-45')}>
          {list.length === 0 && <li className="text-[11px] text-fg-3">30 天内无扣款</li>}
          {list.map((c) => (
            <li key={`${c.name}-${c.localDate}`} className="flex items-baseline gap-2 text-[10.5px] leading-[14px]">
              <span className="num w-[46px] shrink-0 font-semibold whitespace-nowrap">{fmtDate(c.localDate, today)}</span>
              <span className="min-w-0 flex-1 truncate text-fg-2">{c.name}</span>
              <span className="num shrink-0">{fmtMoney(c.amountMinor, c.currency, { compact: true })}</span>
            </li>
          ))}
        </ul>
        <AsOf s={s} />
      </div>
    </Shell>
  );
}

/* ---------------- 6. Plan limits ---------------- */

const quotasOf = (s: WidgetSnapshot): WidgetQuota[] => s.quotas ?? [];
const qPct = (q: WidgetQuota) => (q.remainingFraction === null ? '—' : `${Math.round(q.remainingFraction * 100)}%`);
const qTone = (q: WidgetQuota) => (q.state === 'exhausted' ? 'text-danger' : q.state === 'runs_out' ? 'text-warn' : q.state === 'unknown' ? 'text-fg-3' : 'text-fg');
const qBar = (q: WidgetQuota) => (q.state === 'exhausted' ? 'bg-danger' : q.state === 'runs_out' ? 'bg-warn' : 'bg-fg');
/** Relative to the snapshot's own time: a widget never reads the live clock. */
function qNote(q: WidgetQuota, s: WidgetSnapshot): string {
  const at = Date.parse(s.asOfUtc);
  if (q.state === 'unknown') return '读数未知';
  if (q.state === 'exhausted') return `已用完 · ${fmtSoon(q.resetAtUtc, s.displayZone, at)} 重置`;
  if (q.state === 'runs_out') return `${fmtSoon(q.runsOutAtUtc!, s.displayZone, at).replace(/ \d\d:\d\d$/, '')}用完`;
  return `${fmtSoon(q.resetAtUtc, s.displayZone, at)} 重置`;
}

function QuotaBar({ q, height }: { q: WidgetQuota; height: number }) {
  return (
    <div className="w-full overflow-hidden rounded-full bg-subtle" style={{ height }} aria-hidden>
      {q.remainingFraction !== null && <div className={cx('h-full rounded-full', qBar(q))} style={{ width: `${q.remainingFraction * 100}%` }} />}
    </div>
  );
}

function NoQuota() {
  return <span className="text-[11px] leading-4 text-fg-3">暂无额度数据</span>;
}

export function QuotaCompact({ snapshot: s, className }: Props) {
  const q = quotasOf(s)[0];
  return (
    <Shell size="compact" kind="quota" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>{q ? q.name : '套餐额度'}</Eyebrow>
      {q ? (
        <>
          <div className={cx('flex min-w-0 items-baseline justify-between gap-2', s.stale && 'opacity-45')}>
            <span className={cx('num shrink-0 text-[18px] leading-5 font-bold tracking-tight', qTone(q))}>{qPct(q)}</span>
            <span className={cx('num min-w-0 truncate text-[9.5px]', q.state === 'ok' ? 'text-fg-3' : qTone(q))}>{qNote(q, s)}</span>
          </div>
          <div className={cx(s.stale && 'opacity-45')}>
            <QuotaBar q={q} height={6} />
          </div>
        </>
      ) : (
        <NoQuota />
      )}
    </Shell>
  );
}

/** The ring layout's mark: an arc per share left, a dashed empty track when unknown. */
function QuotaDial({ q, size, stroke, children }: { q: WidgetQuota; size: number; stroke: number; children?: ReactNode }) {
  return (
    <RingMeter value={q.remainingFraction} size={size} stroke={stroke} arc={qTone(q)}>
      {children}
    </RingMeter>
  );
}

export function QuotaSmall({ snapshot: s, className, quotaLayout = 'bars' }: Props) {
  const list = quotasOf(s).slice(0, 3);
  return (
    <Shell size="small" kind="quota" s={s} className={cx('flex-col justify-between', className)}>
      <Eyebrow s={s}>套餐额度</Eyebrow>
      {list.length === 0 ? (
        <NoQuota />
      ) : quotaLayout === 'cards' ? (
        // Same three plans as the bars, each a small ring with its share inside, the name and note beside it.
        // text-left: on the home grid the widget sits in a button, which would centre it.
        <div className={cx('flex flex-col gap-1.5 text-left', s.stale && 'opacity-45')} data-quota-layout="cards">
          {list.map((q) => (
            <div key={q.name} className="flex min-w-0 items-center gap-2">
              <QuotaDial q={q} size={30} stroke={3}>
                <span className={cx('num text-[8.5px] leading-none font-bold tracking-tight', qTone(q))}>{qPct(q)}</span>
              </QuotaDial>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[11px] leading-[14px] font-semibold">{q.name}</p>
                <p className={cx('num truncate text-[9px] leading-[11px]', q.state === 'ok' ? 'text-fg-3' : qTone(q))}>{qNote(q, s)}</p>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className={cx('flex flex-col gap-2', s.stale && 'opacity-45')} data-quota-layout="bars">
          {list.map((q) => (
            <div key={q.name} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] leading-[14px] font-semibold">{q.name}</span>
                <span className={cx('num shrink-0 text-[12px] leading-[14px] font-bold', qTone(q))}>{qPct(q)}</span>
              </div>
              <QuotaBar q={q} height={4} />
            </div>
          ))}
        </div>
      )}
      <AsOf s={s} compact />
    </Shell>
  );
}

export function QuotaMedium({ snapshot: s, className, quotaLayout = 'bars' }: Props) {
  const list = quotasOf(s).slice(0, 4);
  return (
    <Shell size="medium" kind="quota" s={s} className={cx('flex-col justify-between', className)}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[10px] leading-[14px] font-semibold tracking-[0.04em] text-fg-2">套餐额度</span>
        {s.stale ? <StalePill /> : <AsOf s={s} />}
      </div>
      {list.length === 0 ? (
        <NoQuota />
      ) : quotaLayout === 'cards' ? (
        // Up to four rings side by side, share in the middle, name and note under each.
        <div className={cx('grid grid-cols-4 gap-2', s.stale && 'opacity-45')} data-quota-layout="cards">
          {list.map((q) => (
            <div key={q.name} className="flex min-w-0 flex-col items-center text-center">
              <QuotaDial q={q} size={52} stroke={4.5}>
                <span className={cx('num text-[13px] leading-4 font-bold', qTone(q))}>{qPct(q)}</span>
              </QuotaDial>
              <p className="mt-1.5 w-full truncate text-[10.5px] leading-[14px] font-semibold">{q.name}</p>
              <p className={cx('num w-full truncate text-[9px] leading-3', q.state === 'ok' ? 'text-fg-3' : qTone(q))}>{qNote(q, s)}</p>
            </div>
          ))}
        </div>
      ) : (
        <div className={cx('flex flex-col gap-2', s.stale && 'opacity-45')} data-quota-layout="bars">
          {list.map((q) => (
            <div key={q.name} className="grid grid-cols-[104px_minmax(0,1fr)_36px] items-center gap-x-2.5">
              <span className="truncate text-[11.5px] leading-4 font-semibold">{q.name}</span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <QuotaBar q={q} height={5} />
                <span className={cx('num truncate text-[9.5px] leading-3', q.state === 'ok' ? 'text-fg-3' : qTone(q))}>{qNote(q, s)}</span>
              </div>
              <span className={cx('num text-right text-[13px] leading-4 font-bold', qTone(q))}>{qPct(q)}</span>
            </div>
          ))}
        </div>
      )}
    </Shell>
  );
}

/* ---------------- registry ---------------- */

export interface WidgetStyle {
  key: WidgetStyleKey;
  name: string;
  description: string;
  Compact: (p: Props) => JSX.Element;
  Small: (p: Props) => JSX.Element;
  Medium: (p: Props) => JSX.Element;
}

export const WIDGET_STYLES: WidgetStyle[] = [
  { key: 'countdown', name: '倒计时', description: '离下一次续费还剩几天和扣多少，圆环随时间收缩，扣款当天转为警示色；2×4 另列之后两笔。', Compact: CountdownCompact, Small: CountdownSmall, Medium: CountdownMedium },
  { key: 'timeline', name: '时间轴', description: '30 天刻度上的每一笔扣款，同日叠放，▲ 标出取消截止日。', Compact: TimelineCompact, Small: TimelineSmall, Medium: TimelineMedium },
  { key: 'ledger', name: '账本', description: '各订阅在 30 天扣款中的占比；缺汇率的金额单独标出，不混入。', Compact: LedgerCompact, Small: LedgerSmall, Medium: LedgerMedium },
  { key: 'calendar', name: '日历', description: '五周月历（2×1 为未来 7 天），圆点为扣款日，橙圈为取消截止日。', Compact: CalendarCompact, Small: CalendarSmall, Medium: CalendarMedium },
  { key: 'quota', name: '额度', description: '各套餐本周/本月还剩多少，最紧的排前面；照现在速度会提前用完的标橙，读数未知不显示旧数字。2×2 / 2×4 按「设置 → 显示样式」显示长条或圆环。', Compact: QuotaCompact, Small: QuotaSmall, Medium: QuotaMedium },
  { key: 'summary', name: '摘要', description: '总额、下一笔与待决定数量。', Compact: WidgetCompact, Small: WidgetSmall, Medium: WidgetMedium },
];

export const styleOf = (key: WidgetStyleKey): WidgetStyle => WIDGET_STYLES.find((w) => w.key === key) ?? WIDGET_STYLES[0]!;

/** One widget in one of its three sizes. */
export function WidgetView({ style, size, snapshot, className, quotaLayout }: { style: WidgetStyleKey; size: WidgetSize; snapshot: WidgetSnapshot; className?: string; quotaLayout?: QuotaLayout }) {
  const w = styleOf(style);
  const C = size === 'compact' ? w.Compact : size === 'small' ? w.Small : w.Medium;
  return <C snapshot={snapshot} className={className} quotaLayout={quotaLayout} />;
}

/* ---------------- in words ---------------- */

const QUOTA_WINDOW: Record<WidgetQuota['window'], string> = { five_hour: '5 小时', weekly: '本周', monthly: '本月' };

/**
 * What a widget shows, as one sentence for screen readers: the same numbers, dates and
 * names as the picture, about as many as fit on that size, plus the "截至" time and
 * whether the snapshot is out of date. Built from the snapshot only, like the picture.
 */
export function widgetSpeech(style: WidgetStyleKey, size: WidgetSize, s: WidgetSnapshot): string {
  const today = dayOf(s);
  const money = (c: { amountMinor: number; currency: string }) => fmtMoney(c.amountMinor, c.currency, { compact: true });
  const charge = (c: WidgetCharge) => `${fmtDate(c.localDate, today)} ${c.name} ${money(c)}`;
  const listed = (list: WidgetCharge[], max: number) =>
    list.length === 0 ? null : list.slice(0, max).map(charge).join('，') + (list.length > max ? `，另 ${list.length - max} 笔` : '');
  const total = () => {
    const h = headline(s);
    return h.main === '—' ? '30 天内无扣款' : `30 天预计 ${h.main}${h.note ? `，${h.note}` : ''}`;
  };
  const decision = () => {
    const d = s.nextDecision;
    if (!d || d.daysLeft < 0 || d.daysLeft > 30) return null;
    return `${d.name} ${d.kind === 'cancel_by' ? '取消截止' : '待决定续费'} ${fmtDate(d.targetLocalDate, today)}`;
  };
  const charges = chargesOf(s);
  const parts: Array<string | null> = [];

  if (style === 'summary') {
    parts.push(total());
    parts.push(s.nextDueLocalDate ? `下一笔 ${fmtDate(s.nextDueLocalDate, today)} ${s.nextDueName ?? ''}`.trim() : '暂无续费');
    if (size === 'medium' || s.pendingDecisionsCount > 0) parts.push(`${s.pendingDecisionsCount} 项待决定`);
  } else if (style === 'countdown') {
    const n = nextRenewal(s);
    if (!n) parts.push('30 天内无续费');
    else {
      const when = fmtRelativeDays(n.days);
      parts.push(`下一次续费 ${n.name}，${when}，${[fmtDate(n.date, today), n.amount].filter(Boolean).join(' ')}${n.sameDay > 1 ? `，当天共 ${n.sameDay} 笔` : ''}`);
      if (size === 'medium') {
        const after = listed(charges.slice(1, 3), 2);
        if (after) parts.push(`之后 ${after}`);
      }
    }
  } else if (style === 'timeline') {
    if (size === 'small') parts.push(listed(charges, 3) ?? '30 天内无扣款');
    else {
      parts.push(total());
      if (charges.length > 0) parts.push(`共 ${charges.length} 笔，最近 ${charge(charges[0]!)}`);
      parts.push(decision());
    }
  } else if (style === 'ledger') {
    const { slices, unconverted, total: sum, currency } = ledger(s);
    parts.push(currency ? `30 天构成 ${fmtMoney(sum, currency, { compact: true })}` : '30 天内无可合计的扣款');
    const shown = size === 'compact' ? 1 : size === 'small' ? 2 : 4;
    if (currency && slices.length > 0) parts.push(slices.slice(0, shown).map((sl) => `${sl.name} ${fmtMoney(sl.minor, currency, { compact: true })}`).join('，'));
    if (unconverted.length > 0) parts.push(`另 ${unconverted.map(money).join(' + ')} 缺汇率，未计入`);
  } else if (style === 'calendar') {
    if (size === 'compact') {
      const week = charges.filter((c) => diffDays(today, c.localDate) <= 6);
      parts.push(week.length > 0 ? `7 天内 ${week.length} 笔扣款：${listed(week, 3)}` : '7 天内无扣款');
    } else {
      parts.push(monthLabel(s));
      parts.push(charges.length > 0 ? `扣款日 ${listed(charges, 5)}` : '30 天内无扣款');
    }
    if (s.nextDecision?.kind === 'cancel_by') parts.push(decision());
  } else {
    const list = quotasOf(s).slice(0, size === 'compact' ? 1 : size === 'small' ? 3 : 4);
    if (list.length === 0) parts.push('暂无额度数据');
    for (const q of list) parts.push(q.state === 'unknown' ? `${q.name} 读数未知` : `${q.name} ${QUOTA_WINDOW[q.window]}剩 ${qPct(q)}，${qNote(q, s)}`);
  }

  return [s.stale ? '数据已过期' : null, ...parts, `截至 ${fmtInstant(s.asOfUtc, s.displayZone)}`].filter(Boolean).join('；');
}
