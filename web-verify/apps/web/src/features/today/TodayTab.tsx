import { convertMinor, diffDays, selectRate } from '@subpulse/core';
import { ChevronDown, ExternalLink, Globe, LayoutGrid } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DecisionControl, MockPill, Notice } from '../../components/domain';
import { Badge, Card, EmptyState, PageHeader, ProgressBar, Row, SectionHeader } from '../../components/ui';
import { Amount, DateTile, WeeklyBuckets } from '../../components/visual';
import { useActions } from '../../lib/actions';
import { cx, fmtDate, fmtDateWeek, fmtMoney, fmtRelativeDays, fmtSoon } from '../../lib/format';
import { currentTerm, useDashboard, useLiveSubscriptions } from '../../lib/selectors';
import { useStore } from '../../lib/store';
import { PaymentsStrip } from '../payments/Payments';
import { HeaderArt } from '../../components/HeaderArt';
import { SubscriptionDetailSheet } from '../subs/SubscriptionDetail';
import { QuotaRing } from '../usage/QuotaView';
import { quotaPct, quotaRows, runsOutText, type QuotaRow } from '../usage/quotaRows';
import { useQuotaFeed } from '../../lib/quotaFeed';
import { useUsageModel } from '../usage/useUsageModel';

export function TodayTab() {
  const { today, settings } = useStore();
  const { queue } = useDashboard();
  const pending = queue.filter((e) => e.needsAction).length;
  return (
    <div className="flex flex-col gap-section px-page pt-3 pb-6">
      <PageHeader
        eyebrow={
          // The zone sits with the date it decides, leaving the right side to the header art.
          <span className="inline-flex items-center gap-1.5">
            {pending > 0 ? `${pending} 项待决定` : '一切就绪'}
            <span aria-hidden>·</span>
            <span className="inline-flex items-center gap-1" title="「今天」按展示时区判定，不影响任何账单日">
              <Globe size={11} aria-hidden />
              {settings.displayZone.split('/').pop()?.replace(/_/g, ' ')}
            </span>
          </span>
        }
        title={fmtDateWeek(today)}
        art={<HeaderArt page="today" />}
      />
      <ForecastCard />
      <DecisionQueue />
      <UsageOverview />
      <WidgetEntry />
    </div>
  );
}

/* ---------- 1. Next-30-day forecast ---------- */

function ForecastCard() {
  const { settings, today, setTab, data } = useStore();
  const { projection, conversion, queue } = useDashboard();
  const [expanded, setExpanded] = useState(false);
  const charges = projection.charges;
  const shown = expanded ? charges : charges.slice(0, 3);

  const buckets = useMemo(
    () =>
      charges.map((c) => {
        let convertedMinor: number | null = null;
        if (c.currency === settings.displayCurrency) convertedMinor = c.amountMinor;
        else {
          const rate = selectRate(data.fxRates, c.currency, settings.displayCurrency, today);
          if (rate) convertedMinor = convertMinor(c.amountMinor, c.currency, settings.displayCurrency, rate.rateDecimalStr);
        }
        return { localDate: c.localDate, name: c.name, amountMinor: c.amountMinor, currency: c.currency, convertedMinor };
      }),
    [charges, data.fxRates, settings.displayCurrency, today],
  );
  const deadlines = queue.filter((e) => e.needsAction && e.cancelByLocalDate).map((e) => e.cancelByLocalDate!);

  return (
    <Card className="overflow-hidden">
      <div className="px-card pt-card pb-3">
        <div className="flex items-center justify-between">
          <h2 className="text-caption font-medium text-fg-2">未来 30 天预计扣款</h2>
          <span className="num text-micro text-fg-3">
            {charges.length > 0 ? `${charges.length} 笔 · ` : ''}
            {fmtDate(projection.fromLocalDate, today)} – {fmtDate(projection.toLocalDate, today)}
          </span>
        </div>

        {charges.length === 0 ? (
          <p className="num mt-2 text-display text-fg-3">—</p>
        ) : conversion.complete ? (
          <div className="mt-1.5">
            <Amount minor={conversion.convertedMinor ?? 0} currency={settings.displayCurrency} size="display" />
            {conversion.originalTotals.length > 1 || conversion.originalTotals[0]?.currency !== settings.displayCurrency ? (
              <p className="num mt-0.5 text-caption text-fg-3">
                原币 {conversion.originalTotals.map((t) => fmtMoney(t.amountMinor, t.currency)).join(' + ')} · 按手动汇率折算
              </p>
            ) : null}
          </div>
        ) : (
          <div className="mt-1.5 flex flex-col gap-1">
            {/* Honest mode: a missing FX rate means no single total. */}
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              {conversion.originalTotals.map((t, i) => (
                <span key={t.currency} className="inline-flex items-baseline gap-3">
                  {i > 0 && <span className="text-title font-light text-fg-3">+</span>}
                  <Amount minor={t.amountMinor} currency={t.currency} size={i === 0 ? 'display' : 'title'} />
                </span>
              ))}
            </div>
            {conversion.partialConvertedMinor > 0 && (
              <p className="num text-caption text-fg-3">
                其中可折算部分 ≈ {fmtMoney(conversion.partialConvertedMinor, settings.displayCurrency)}（不含 {conversion.missingCurrencies.join('、')}）
              </p>
            )}
          </div>
        )}

        {charges.length > 0 && (
          <div className="mt-3 border-t border-line pt-1.5">
            <WeeklyBuckets charges={buckets} today={today} currency={settings.displayCurrency} deadlines={deadlines} />
          </div>
        )}

        {!conversion.complete && charges.length > 0 && (
          <div className="mt-3">
            <Notice
              action={
                <button type="button" className="shrink-0 font-medium underline underline-offset-2" onClick={() => setTab('settings', 'fx')}>
                  补汇率
                </button>
              }
            >
              缺少 {conversion.missingCurrencies.map((c) => `${c}→${settings.displayCurrency}`).join('、')} 汇率，暂不合计为单一金额
            </Notice>
          </div>
        )}
      </div>

      {charges.length > 0 && (
        <>
          <div className="border-t border-line">
            {shown.map((c, i) => (
              <div key={`${c.subscriptionId}-${c.localDate}`} className="relative flex items-center gap-3 px-card py-2.5">
                {i > 0 && <span className="absolute top-0 right-0 left-[68px] h-px bg-line" aria-hidden />}
                <DateTile date={c.localDate} today={today} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium text-fg">{c.name}</p>
                  <p className="num text-caption text-fg-3">{fmtRelativeDays(diffDays(today, c.localDate))}</p>
                </div>
                <Amount minor={c.amountMinor} currency={c.currency} />
              </div>
            ))}
          </div>
          {charges.length > 3 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="flex w-full items-center justify-center gap-1 border-t border-line py-2.5 text-caption text-fg-2 hover:bg-subtle/60"
            >
              {expanded ? '收起' : `查看全部 ${charges.length} 笔`}
              <ChevronDown size={14} className={cx('transition-transform', expanded && 'rotate-180')} aria-hidden />
            </button>
          )}
        </>
      )}
      <PaymentsStrip />
    </Card>
  );
}

/* ---------- 2. Decision queue ---------- */

/** Square countdown tile: days left until the cancel-by deadline. */
function CountdownTile({ days, known }: { days: number | null; known: boolean }) {
  const overdue = known && days !== null && days < 0;
  const urgent = known && days !== null && days >= 0 && days <= 3;
  return (
    <span
      className={cx(
        'flex h-[46px] w-[46px] shrink-0 flex-col items-center justify-center rounded-[12px]',
        !known ? 'border border-dashed border-line-strong text-fg-3' : overdue ? 'bg-danger-bg text-danger' : urgent ? 'bg-warn-bg text-warn' : 'bg-subtle text-fg',
      )}
    >
      {known && days !== null ? (
        <>
          <span className="num text-[19px] leading-5 font-bold tracking-tight">{Math.abs(days)}</span>
          <span className="text-[9px] leading-3 font-medium opacity-80">{overdue ? '天前' : days === 0 ? '今天' : '天'}</span>
        </>
      ) : (
        <span className="text-[10px] leading-3 font-medium">未知</span>
      )}
    </span>
  );
}

function DecisionQueue() {
  const { queue } = useDashboard();
  const { data, today } = useStore();
  const subs = useLiveSubscriptions();
  const actions = useActions();
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDecided, setShowDecided] = useState(false);

  const pending = queue.filter((e) => e.needsAction);
  const decided = queue.filter((e) => !e.needsAction);
  const list = showDecided ? [...pending, ...decided] : pending;

  return (
    <section aria-labelledby="dq-title">
      <SectionHeader title={<span id="dq-title">需要做决定</span>} meta={pending.length > 0 ? `${pending.length} 项` : undefined} />
      <Card>
        {queue.length === 0 ? (
          <EmptyState title="没有待处理的续费" body="活跃订阅的取消截止日会出现在这里。" />
        ) : (
          <div>
            {list.length === 0 && <p className="px-card py-4 text-caption text-fg-3">全部已决定，暂时没有需要处理的项目。</p>}
            {list.map((e, i) => {
              const sub = subs.find((s) => s.id === e.subscriptionId);
              const term = sub ? currentTerm(sub, data.terms, today) : null;
              const overdue = e.daysUntilCancelBy !== null && e.daysUntilCancelBy < 0;
              const urgent = e.daysUntilCancelBy !== null && e.daysUntilCancelBy >= 0 && e.daysUntilCancelBy <= 3;
              return (
                <article key={e.subscriptionId} className={cx('relative flex flex-col gap-3 px-card py-3.5', !e.needsAction && 'opacity-60')}>
                  {i > 0 && <span className="absolute top-0 right-card left-card h-px bg-line" aria-hidden />}
                  <div className="flex items-center gap-3">
                    <CountdownTile days={e.daysUntilCancelBy} known={e.cancelByKnown} />
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpenId(e.subscriptionId)}>
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-card text-fg">{e.name}</span>
                        {!e.autoRenew && <Badge tone="outline">手动续费</Badge>}
                      </div>
                      <p className={cx('num mt-0.5 truncate text-caption', overdue ? 'text-danger' : urgent ? 'text-warn' : 'text-fg-3')}>
                        {e.cancelByKnown && e.cancelByLocalDate
                          ? overdue
                            ? `已过取消截止日 · ${fmtDate(e.cancelByLocalDate, today)}`
                            : `${fmtDate(e.cancelByLocalDate, today)}前取消 · ${fmtDate(e.nextRenewalLocalDate, today)}续费`
                          : `截止日未知 · ${fmtDate(e.nextRenewalLocalDate, today)}续费`}
                      </p>
                    </button>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {term && <Amount minor={term.amountMinor} currency={term.currency} />}
                      {e.cancelActionUrl && (
                        <a
                          href={e.cancelActionUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-micro text-fg-3 underline-offset-2 hover:text-fg hover:underline"
                        >
                          退订 <ExternalLink size={10} aria-hidden />
                        </a>
                      )}
                    </div>
                  </div>
                  <DecisionControl compact value={e.decisionState} onChange={(v) => actions.setDecision(e.subscriptionId, v)} />
                </article>
              );
            })}
          </div>
        )}
        {decided.length > 0 && (
          <button
            type="button"
            onClick={() => setShowDecided((v) => !v)}
            className="flex w-full items-center justify-center gap-1 border-t border-line py-2.5 text-caption text-fg-2 hover:bg-subtle/60"
          >
            {showDecided ? '隐藏已决定的项目' : `显示已决定继续留用的 ${decided.length} 项`}
          </button>
        )}
      </Card>
      <SubscriptionDetailSheet id={openId} onClose={() => setOpenId(null)} />
    </section>
  );
}

/* ---------- 3. Plan limits (V2 mock) ---------- */

const QUOTA_TONE = { exhausted: 'danger', runs_out: 'warning', ok: 'neutral', unknown: 'neutral' } as const;
/** Ring tiles on Today: two rows of two, most urgent first; the rest is counted in the footnote. */
const TODAY_CARDS = 4;

/** Plan limits at a glance, as bars or ring tiles like the usage tab (设置 → 显示样式 → 概览). */
function UsageOverview() {
  const { setTab, nowMs, settings } = useStore();
  const { scenario } = useUsageModel();
  const { readings: quotas, status: feedStatus } = useQuotaFeed();
  const live = useLiveSubscriptions();
  const rows = useMemo(() => quotaRows(quotas, live, nowMs), [quotas, live, nowMs]);
  const urgent = rows.filter((r) => r.lead.state === 'exhausted' || r.lead.state === 'runs_out');
  const ok = rows.filter((r) => r.lead.state === 'ok');
  const unknown = rows.length - urgent.length - ok.length;
  const lowest = ok[0];
  const zone = settings.displayZone;
  const cards = settings.layouts.today === 'cards';

  const footnote = cards
    ? [rows.length > TODAY_CARDS && `另有 ${rows.length - TODAY_CARDS} 个套餐`, unknown > 0 && `${unknown} 个读数未知，不按满额或 0 计`]
    : [urgent.length > 2 && `另有 ${urgent.length - 2} 个也快用完`, urgent.length > 0 && ok.length > 0 && `${ok.length} 个够用`, unknown > 0 && `${unknown} 个读数未知，不按满额或 0 计`];
  const note = footnote.filter(Boolean).join(' · ');

  return (
    <section aria-labelledby="uo-title">
      <SectionHeader
        title={
          <span id="uo-title" className="inline-flex items-center gap-2">
            套餐额度 <MockPill />
          </span>
        }
        meta={`场景：${scenario.label}`}
      />
      <Card>
        <Row onClick={() => setTab('usage')} chevron className="items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            {rows.length === 0 ? (
              <span className="text-body text-fg-2">{feedStatus === 'loading' ? '正在获取额度…' : feedStatus === 'error' ? '暂时没能获取额度' : '还没有额度数据'}</span>
            ) : cards ? (
              <>
                <span className="text-body font-medium text-fg">
                  {urgent.length > 0 ? `${urgent.length} 个套餐额度需要留意` : ok.length > 0 ? `${ok.length} 个套餐额度都够用` : '额度读数暂时未知'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {rows.slice(0, TODAY_CARDS).map((r) => (
                    <QuotaTile key={r.sub.id} row={r} zone={zone} nowMs={nowMs} />
                  ))}
                </div>
              </>
            ) : urgent.length > 0 ? (
              urgent.slice(0, 2).map((r) => (
                <div key={r.sub.id} className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-body font-medium text-fg">{r.sub.name}</span>
                    <span className={cx('num text-title font-semibold', r.lead.state === 'exhausted' ? 'text-danger' : 'text-warn')}>{quotaPct(r.lead.remainingFraction ?? 0)}</span>
                  </div>
                  <ProgressBar value={r.lead.remainingFraction ?? 0} tone={QUOTA_TONE[r.lead.state]} label={`${r.sub.name} 剩余额度`} />
                  <span className={cx('num text-caption', r.lead.state === 'exhausted' ? 'text-danger' : 'text-warn')}>
                    {r.lead.state === 'exhausted'
                      ? `已用完 · ${fmtSoon(r.lead.resetAtUtc, zone, nowMs)} 重置`
                      : `${runsOutText(r.lead, zone, nowMs)} · ${fmtSoon(r.lead.resetAtUtc, zone, nowMs)} 重置`}
                  </span>
                </div>
              ))
            ) : lowest ? (
              <div className="flex flex-col gap-1">
                <span className="text-body font-medium text-fg">{ok.length} 个套餐额度都够用</span>
                <ProgressBar value={lowest.lead.remainingFraction!} label={`${lowest.sub.name} 剩余额度`} />
                <span className="num text-caption text-fg-2">
                  剩得最少：{lowest.sub.name} {quotaPct(lowest.lead.remainingFraction!)} · {fmtSoon(lowest.lead.resetAtUtc, zone, nowMs)} 重置
                </span>
              </div>
            ) : (
              // Every reading is unknown: say so rather than "0 个都够用" or an empty bar.
              <div className="flex flex-col gap-0.5">
                <span className="text-body font-medium text-fg">额度读数暂时未知</span>
                <span className="text-caption text-fg-3">读数过时或周期已重置，等新数据</span>
              </div>
            )}
            {rows.length > 0 && note && <p className="num text-micro text-fg-3">{note}</p>}
          </div>
        </Row>
      </Card>
    </section>
  );
}

/** One plan in Today's card layout: a small ring with the share left, the name and what to expect. */
function QuotaTile({ row, zone, nowMs }: { row: QuotaRow; zone: string; nowMs: number }) {
  const a = row.lead;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md bg-subtle/60 p-2">
      <QuotaRing a={a} name={row.sub.name} size={40} stroke={4} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-caption font-medium text-fg">{row.sub.name}</p>
        <p
          className={cx(
            'num truncate text-micro',
            a.state === 'exhausted' ? 'font-medium text-danger' : a.state === 'runs_out' ? 'text-warn' : a.state === 'ok' ? 'text-pos' : 'text-fg-3',
          )}
        >
          {a.state === 'exhausted' ? '已用完' : a.state === 'runs_out' ? runsOutText(a, zone, nowMs).replace('照现在速度', '预计') : a.state === 'ok' ? '够用' : '未知'}
        </p>
      </div>
    </div>
  );
}

/* ---------- 4. Widget entry ---------- */

function WidgetEntry() {
  const { setTab, data, settings } = useStore();
  return (
    <Card>
      <Row onClick={() => setTab('settings', 'widget-lab')} chevron>
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-subtle text-fg-2" aria-hidden>
          <LayoutGrid size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body text-fg">桌面小组件预览</p>
          <p className="num text-caption text-fg-3">
            {settings.widgets.length} 个小组件 · 快照 #{data.widgetSnapshot?.snapshotRev ?? 0}
          </p>
        </div>
      </Row>
    </Card>
  );
}

