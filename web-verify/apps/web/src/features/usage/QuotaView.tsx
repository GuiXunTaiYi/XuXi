import type { QuotaAssessment, QuotaReading } from '@subpulse/core';
import { ChevronDown, LayoutGrid, RotateCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button, Card, Divided, IconButton, ProgressBar, SectionHeader } from '../../components/ui';
import { RingMeter } from '../../components/visual';
import { cx, fmtAgo, fmtSoon } from '../../lib/format';
import { useQuotaFeed } from '../../lib/quotaFeed';
import { useLiveSubscriptions } from '../../lib/selectors';
import { MAX_WIDGETS } from '../../lib/state';
import { useStore } from '../../lib/store';
import { newWidgetId } from '../../lib/widgets';
import { quotaPct as pct, quotaRows, runsOutText, type QuotaRow as Row } from './quotaRows';

const WINDOW_LABEL = { five_hour: '5 小时窗口', weekly: '本周', monthly: '本月' } as const;

type Tone = 'neutral' | 'warning' | 'danger';
const toneOf = (a: QuotaAssessment): Tone => (a.state === 'exhausted' ? 'danger' : a.state === 'runs_out' ? 'warning' : 'neutral');
const TONE_TEXT: Record<Tone, string> = { neutral: 'text-fg', warning: 'text-warn', danger: 'text-danger' };
const TONE_ARC: Record<Tone, string> = { neutral: 'text-accent', warning: 'text-warn', danger: 'text-danger' };

/**
 * How much of each plan's limit is left, when it resets, and whether the current pace lasts.
 * Bars or ring cards follow the usage page's own 显示样式 (设置 → 显示样式 → 用量).
 */
export function QuotaView({ quotas }: { quotas: readonly QuotaReading[] }) {
  const { nowMs, settings, updateSettings, setTab, toast } = useStore();
  const feed = useQuotaFeed();
  const subs = useLiveSubscriptions();
  const [showRest, setShowRest] = useState(false);
  const { quotaFiveHour: fiveHour } = settings;
  const layout = settings.layouts.usage;

  const all = useMemo(() => quotaRows(quotas, subs, nowMs), [quotas, subs, nowMs]);
  const rows = useMemo(() => (fiveHour ? all : hideFiveHour(all)), [all, fiveHour]);
  const hasFiveHour = all.some((r) => r.fiveHour);

  const rest = subs.filter((s) => s.status === 'active' && !rows.some((r) => r.sub.id === s.id));
  // Only readings actually on screen date the section.
  const latest = rows
    .flatMap((r) => [r.main, r.fiveHour])
    .reduce<string | null>((m, a) => (a && (m === null || a.reading.observedAtUtc > m) ? a.reading.observedAtUtc : m), null);
  const zone = settings.displayZone;
  const onWidget = settings.widgets.some((w) => w.style === 'quota');
  /** Puts a 2×2 quota widget on the previewed home screen (unless one is there) and opens it. */
  const toWidgets = () => {
    if (!onWidget) {
      if (settings.widgets.length >= MAX_WIDGETS) toast(`小组件已有 ${MAX_WIDGETS} 个，删掉一个再添加`);
      else {
        updateSettings({ widgets: [...settings.widgets, { id: newWidgetId(nowMs), style: 'quota', size: 'small', subscriptionIds: null }] });
        toast('已添加「额度」小组件');
      }
    }
    setTab('settings', 'widget-lab');
  };

  const restList = rest.length > 0 && (
    <>
      <button
        type="button"
        aria-expanded={showRest}
        onClick={() => setShowRest((v) => !v)}
        className="flex w-full items-center justify-between px-card py-3 text-left text-caption text-fg-3 hover:text-fg-2"
      >
        {rows.length === 0 ? `${rest.length} 个订阅` : `另有 ${rest.length} 个订阅暂无${fiveHour ? '' : '周/月'}额度数据`}
        <ChevronDown size={14} className={cx('transition-transform', showRest && 'rotate-180')} aria-hidden />
      </button>
      {showRest && <p className="px-card pb-3 text-caption text-fg-2">{rest.map((s) => s.name).join('、')}</p>}
    </>
  );

  return (
    <section>
      <SectionHeader
        title="各订阅套餐"
        meta={
          feed.status === 'error' ? (
            <span className="text-warn">{latest ? `刷新失败 · 最新读数：${fmtAgo(latest, nowMs)}` : '刷新失败'}</span>
          ) : feed.status === 'loading' ? (
            latest ? `刷新中 · 最新读数：${fmtAgo(latest, nowMs)}` : '刷新中…'
          ) : latest ? (
            `最新读数：${fmtAgo(latest, nowMs)}`
          ) : undefined
        }
        action={<RefreshButton loading={feed.status === 'loading'} onClick={feed.refresh} />}
      />
      <p className="sr-only" aria-live="polite">
        {feed.status === 'error' ? '刷新失败' : feed.status === 'loading' ? '' : feed.checkedAtMs ? '额度已刷新' : ''}
      </p>
      {hasFiveHour && (
        <div className="-mt-1 mb-1.5 flex justify-end">
          <MiniSwitch checked={fiveHour} onChange={(v) => updateSettings({ quotaFiveHour: v })} label="5 小时窗口" />
        </div>
      )}

      {rows.length === 0 ? (
        // One empty state: the reason, with the plans it covers folded in.
        <Card>
          <p className="px-card pt-4 pb-1 text-caption text-fg-3">
            {all.length > 0
              ? '只有 5 小时窗口的读数，打开「5 小时窗口」查看。'
              : feed.status === 'loading'
                ? '正在获取额度…'
                : feed.status === 'error'
                  ? '没能获取额度，稍后会自动再试，也可以点右上角刷新。'
                  : '还没有任何订阅的额度数据。'}
          </p>
          {restList || <div className="h-3" />}
        </Card>
      ) : (
        <>
          {layout === 'bars' ? (
            <Card>
              <Divided inset={16}>
                {rows.map((r) => (
                  <QuotaRow key={r.sub.id} row={r} zone={zone} nowMs={nowMs} />
                ))}
              </Divided>
            </Card>
          ) : (
            <ul aria-label="各套餐额度" className="grid grid-cols-2 gap-2.5">
              {rows.map((r) => (
                <QuotaCard key={r.sub.id} row={r} zone={zone} nowMs={nowMs} />
              ))}
            </ul>
          )}
          {restList && <Card className="mt-2.5">{restList}</Card>}
        </>
      )}

      {all.length > 0 && (
        <>
          <p className="mt-2 px-1 text-micro text-fg-3">「够用」按本周期至今的平均速度推算。读数过时或周期已重置时显示「未知」，不沿用旧数字。</p>
          <div className="mt-1 flex items-center justify-between gap-3 px-1">
            <span className="text-micro text-fg-3">{onWidget ? '桌面小组件里已有「额度」' : '额度也可以放进桌面小组件'}</span>
            <Button size="sm" variant="ghost" className="-mr-2 text-fg-2" onClick={toWidgets}>
              <LayoutGrid size={13} aria-hidden /> {onWidget ? '查看小组件' : '添加额度小组件'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * The 5-hour window switched off: weekly / monthly limits only. A used-up window still shows,
 * since it is why the plan cannot be used right now; a plan with nothing else drops out.
 */
function hideFiveHour(rows: readonly Row[]): Row[] {
  return rows
    .map((r) => ({ ...r, fiveHour: r.fiveHour?.state === 'exhausted' ? r.fiveHour : null }))
    .filter((r) => r.main || r.fiveHour)
    .map((r) => ({ ...r, lead: (r.main ?? r.fiveHour)! }));
}

/** Fetches the gateway's latest readings; spins while it does. */
function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <IconButton label="刷新额度" onClick={onClick} disabled={loading} aria-busy={loading} className="-mr-2 -mb-1.5 h-8 w-8 disabled:opacity-60">
      <RotateCw size={15} aria-hidden className={cx(loading && 'motion-safe:animate-spin')} />
    </IconButton>
  );
}

function MiniSwitch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="inline-flex h-8 shrink-0 items-center gap-2 text-caption text-fg-2 hover:text-fg">
      {label}
      <span aria-hidden className={cx('relative h-5 w-[34px] rounded-full transition-colors', checked ? 'bg-accent' : 'bg-line-strong')}>
        <span className={cx('absolute top-[2px] left-0 h-4 w-4 rounded-full bg-surface shadow-card transition-transform', checked ? 'translate-x-4' : 'translate-x-[2px]')} />
      </span>
    </button>
  );
}

function QuotaRow({ row, zone, nowMs }: { row: Row; zone: string; nowMs: number }) {
  const lead = row.lead;
  const sub = row.fiveHour && row.main ? row.fiveHour : null;
  const tone = toneOf(lead);

  return (
    <div className="px-card py-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-body font-medium text-fg">{row.sub.name}</span>
        {lead.remainingFraction === null ? (
          <span className="text-body text-fg-3">未知</span>
        ) : (
          <span className={cx('num text-title font-semibold', TONE_TEXT[tone])}>{pct(lead.remainingFraction)}</span>
        )}
      </div>
      {lead.remainingFraction === null ? (
        <p className="mt-1 text-caption text-fg-3">{unknownText(lead, nowMs)}</p>
      ) : (
        <>
          <div className="mt-2">
            <ProgressBar value={lead.remainingFraction} tone={tone} label={`${row.sub.name} ${WINDOW_LABEL[lead.reading.window]}剩余`} />
          </div>
          <div className="num mt-1.5 flex items-baseline justify-between gap-3 text-caption">
            <span className="min-w-0 truncate text-fg-2">
              {WINDOW_LABEL[lead.reading.window]}剩余 · {fmtSoon(lead.resetAtUtc, zone, nowMs)} 重置
            </span>
            <PaceText a={lead} zone={zone} nowMs={nowMs} />
          </div>
        </>
      )}
      {sub && <FiveHourLine a={sub} name={row.sub.name} zone={zone} nowMs={nowMs} className="mt-3" />}
    </div>
  );
}

/** The card layout: one ring per plan, like the home-screen quota widget. */
function QuotaCard({ row, zone, nowMs }: { row: Row; zone: string; nowMs: number }) {
  const lead = row.lead;
  const sub = row.fiveHour && row.main ? row.fiveHour : null;
  const known = lead.remainingFraction !== null;

  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-line bg-surface p-3.5 shadow-card">
      <p className="truncate text-caption font-medium text-fg">{row.sub.name}</p>
      <div className="mt-2.5 flex items-center gap-3">
        <QuotaRing a={lead} name={row.sub.name} />
        <div className="min-w-0">
          <p className="text-micro text-fg-2">{WINDOW_LABEL[lead.reading.window]}剩余</p>
          {known ? <CardPace a={lead} zone={zone} nowMs={nowMs} /> : <p className="text-caption text-fg-3">未知</p>}
        </div>
      </div>
      <p className="num mt-2.5 text-micro text-fg-2">{known ? `${fmtSoon(lead.resetAtUtc, zone, nowMs)} 重置` : unknownText(lead, nowMs)}</p>
      {sub && <FiveHourLine a={sub} name={row.sub.name} zone={zone} nowMs={nowMs} compact className="mt-3" />}
    </li>
  );
}

/** One plan's lead limit as a ring (also Today's card layout). */
export function QuotaRing({ a, name, size = 56, stroke = 5, className }: { a: QuotaAssessment; name: string; size?: number; stroke?: number; className?: string }) {
  const v = a.remainingFraction;
  const tone = toneOf(a);
  return (
    <RingMeter value={v} size={size} stroke={stroke} arc={TONE_ARC[tone]} label={`${name} ${WINDOW_LABEL[a.reading.window]}剩余 ${v === null ? '未知' : pct(v)}`}>
      <span className={cx('num font-semibold', size < 50 ? 'text-[11px]' : 'text-[15px]', v === null ? 'text-fg-3' : TONE_TEXT[tone], className)}>{v === null ? '—' : pct(v)}</span>
    </RingMeter>
  );
}

/** Pace in a narrow card: the day only, without the 照现在速度 lead-in (the footnote explains the pace). */
function CardPace({ a, zone, nowMs }: { a: QuotaAssessment; zone: string; nowMs: number }) {
  if (a.state === 'exhausted') return <p className="text-caption font-medium text-danger">已用完</p>;
  if (a.state === 'runs_out') return <p className="text-caption text-warn">{runsOutText(a, zone, nowMs).replace('照现在速度', '预计')}</p>;
  return <p className="text-caption text-pos">够用</p>;
}

/** The 5-hour window under the main limit: a thinner, grey bar that only takes a colour when it runs short. */
function FiveHourLine({ a, name, zone, nowMs, compact, className }: { a: QuotaAssessment; name: string; zone: string; nowMs: number; compact?: boolean; className?: string }) {
  const v = a.remainingFraction;
  const fill = a.state === 'exhausted' ? 'bg-danger' : a.state === 'runs_out' ? 'bg-warn' : 'bg-fg-3';
  const status = a.state === 'runs_out' ? <span className="text-warn">很快用完</span> : a.state === 'exhausted' ? <span className="font-medium text-danger">已用完</span> : null;
  const reset = v !== null && `${fmtSoon(a.resetAtUtc, zone, nowMs)} 重置`;
  return (
    <div className={className}>
      <div
        className={cx('h-[3px] w-full overflow-hidden rounded-full', v === 0 ? 'bg-danger/30' : 'bg-subtle')}
        role="progressbar"
        aria-label={`${name} 5 小时窗口剩余`}
        aria-valuetext={v === null ? '未知' : undefined}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={v === null ? undefined : Math.round(v * 100)}
      >
        {v !== null && <div className={cx('h-full rounded-full', fill)} style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%` }} />}
      </div>
      {compact ? (
        // A narrow card: the share on one line, the status and the reset on the next, neither cut off.
        <div className="num mt-1 text-micro text-fg-2">
          <p>5 小时 · {v === null ? '未知' : `剩 ${pct(v)}`}</p>
          {(status || reset) && (
            <p>
              {status}
              {status && reset && ' · '}
              {reset}
            </p>
          )}
        </div>
      ) : (
        <div className="num mt-1 flex items-baseline justify-between gap-2 text-micro text-fg-2">
          <span className="min-w-0 truncate">
            5 小时窗口 {v === null ? '未知' : `剩 ${pct(v)}`}
            {status && <> · {status}</>}
          </span>
          {reset && <span className="shrink-0">{reset}</span>}
        </div>
      )}
    </div>
  );
}

function PaceText({ a, zone, nowMs }: { a: QuotaAssessment; zone: string; nowMs: number }) {
  if (a.state === 'exhausted') return <span className="shrink-0 font-medium text-danger">已用完</span>;
  if (a.state === 'runs_out') return <span className="shrink-0 text-warn">{runsOutText(a, zone, nowMs)}</span>;
  return <span className="shrink-0 text-pos">够用</span>;
}

function unknownText(a: QuotaAssessment, nowMs: number): string {
  const ago = fmtAgo(a.reading.observedAtUtc, nowMs);
  if (a.unknownReason === 'reset_since_reading') return `上次读到是 ${ago}，之后已重置，等新数据`;
  if (a.unknownReason === 'stale') return `读数来自 ${ago}，已过时，不显示旧数字`;
  return '读数不完整，暂不显示';
}
