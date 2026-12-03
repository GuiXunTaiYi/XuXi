import {
  approxCycleDays,
  convertTotals,
  cycleRuleOf,
  diffDays,
  retreatRenewal,
  SUBSCRIPTION_TEMPLATES,
  type Subscription,
  type SubscriptionCategory,
  type SubscriptionStatus,
  type SubscriptionTemplate,
  type SubscriptionTerm,
} from '@subpulse/core';
import { Plus, Search, Inbox } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DecisionBadge } from '../../components/domain';
import { Card, Chip, EmptyState, IconButton, PageHeader, Sheet, TextInput } from '../../components/ui';
import { Amount, CycleProgress, cycleProgress, RingMeter, SubscriptionIcon } from '../../components/visual';
import { CATEGORY_LABEL, STATUS_LABEL, cx, fmtCycle, fmtDate, fmtMoney, fmtRelativeDays } from '../../lib/format';
import { currentTerm, useLiveSubscriptions } from '../../lib/selectors';
import { useLayout, useStore } from '../../lib/store';
import { HeaderArt } from '../../components/HeaderArt';
import { SubscriptionDetailSheet } from './SubscriptionDetail';
import { SubscriptionFormSheet } from './SubscriptionForm';

type StatusFilter = 'all' | SubscriptionStatus;

/** The subscription list as rows with a cycle hairline, or two columns of cards with a cycle ring (设置 → 显示样式 → 订阅). */
export function SubsTab() {
  const subs = useLiveSubscriptions();
  const cards = useLayout('subs') === 'cards';
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [category, setCategory] = useState<SubscriptionCategory | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [template, setTemplate] = useState<SubscriptionTemplate | null>(null);
  const [creating, setCreating] = useState(false);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return subs
      .filter((s) => status === 'all' || s.status === status)
      .filter((s) => category === 'all' || s.category === category)
      .filter((s) => !needle || s.name.toLowerCase().includes(needle) || s.notes.toLowerCase().includes(needle))
      .sort((a, b) => {
        const rank = (x: SubscriptionStatus) => (x === 'active' ? 0 : x === 'paused' ? 1 : 2);
        return rank(a.status) - rank(b.status) || a.nextRenewalLocalDate.localeCompare(b.nextRenewalLocalDate);
      });
  }, [subs, q, status, category]);

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { all: subs.length, active: 0, paused: 0, canceled: 0 };
    for (const s of subs) c[s.status] += 1;
    return c;
  }, [subs]);

  const usedCategories = useMemo(() => [...new Set(subs.map((s) => s.category))], [subs]);

  return (
    <div className="flex flex-col gap-3 px-page pt-3 pb-6">
      <PageHeader
        eyebrow={`${counts.active} 个活跃 · 共 ${counts.all} 个`}
        title="订阅"
        art={<HeaderArt page="subs" />}
      />

      <StatsStrip />

      {/* Search and add share one row: the add button sits where the thumb already is, and the header stays text + art. */}
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-3" aria-hidden />
          <TextInput type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名称或备注" aria-label="搜索订阅" className="pl-9" />
        </div>
        <IconButton label="新增订阅" onClick={() => setPicking(true)} className="h-11 w-11 shrink-0 rounded-md bg-accent text-on-accent hover:bg-accent hover:text-on-accent hover:opacity-90">
          <Plus size={20} />
        </IconButton>
      </div>

      <div className="no-scrollbar -mx-page flex gap-1.5 overflow-x-auto px-page">
        {(['all', 'active', 'paused', 'canceled'] as const).map((s) => (
          <Chip key={s} active={status === s} onClick={() => setStatus(s)}>
            {s === 'all' ? '全部' : STATUS_LABEL[s]}
            <span className="num opacity-60">{counts[s]}</span>
          </Chip>
        ))}
        <span className="mx-1 w-px shrink-0 self-stretch bg-line" aria-hidden />
        {usedCategories.map((c) => (
          <Chip key={c} active={category === c} onClick={() => setCategory(category === c ? 'all' : c)}>
            {CATEGORY_LABEL[c]}
          </Chip>
        ))}
      </div>

      {filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Inbox size={28} />}
            title={subs.length === 0 ? '还没有订阅' : '没有匹配的订阅'}
            body={subs.length === 0 ? '从常用 AI 服务模板开始，一键填好价格与退订入口。' : '换个关键词或筛选条件试试。'}
          />
        </Card>
      ) : (
        (['active', 'paused', 'canceled'] as const).map((st) => {
          const group = filtered.filter((x) => x.status === st);
          if (group.length === 0) return null;
          return (
            <section key={st} aria-label={STATUS_LABEL[st]}>
              <h2 className="mb-1.5 flex items-center gap-1.5 px-1 text-micro font-semibold tracking-[0.06em] text-fg-3">
                {STATUS_LABEL[st]}
                <span className="num font-medium">{group.length}</span>
              </h2>
              {cards ? (
                <ul className="grid grid-cols-2 gap-2.5">
                  {group.map((x) => (
                    <SubCard key={x.id} sub={x} onOpen={() => setOpenId(x.id)} />
                  ))}
                </ul>
              ) : (
                <Card>
                  {group.map((x, i) => (
                    <SubRow key={x.id} sub={x} first={i === 0} onOpen={() => setOpenId(x.id)} />
                  ))}
                </Card>
              )}
            </section>
          );
        })
      )}

      <TemplatePicker
        open={picking}
        onClose={() => setPicking(false)}
        onPick={(t) => {
          setTemplate(t);
          setPicking(false);
          setCreating(true);
        }}
      />
      <SubscriptionFormSheet open={creating} onClose={() => setCreating(false)} editing={null} template={template} />
      <SubscriptionDetailSheet id={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}

const UNIT_SHORT = { day: '天', week: '周', month: '月', year: '年' } as const;

/** The current price and the start of the current cycle (null without a price, or when the rule cannot step back). */
function useCycle(sub: Subscription) {
  const { data, today } = useStore();
  const t = currentTerm(sub, data.terms, today);
  const prev = useMemo(() => {
    if (!t) return null;
    try {
      return retreatRenewal(sub.nextRenewalLocalDate, cycleRuleOf(sub, t));
    } catch {
      return null;
    }
  }, [sub, t]);
  return { t, prev, today };
}

/** Price per cycle: the amount, and `/月` (or `/3月`) under it. */
function PerCycle({ t, muted }: { t: SubscriptionTerm; muted: boolean }) {
  return (
    <div className="flex shrink-0 flex-col items-end">
      <Amount minor={t.amountMinor} currency={t.currency} muted={muted} />
      <span className="num text-micro text-fg-3">
        /{t.cycleInterval > 1 ? t.cycleInterval : ''}
        {UNIT_SHORT[t.cycleUnit]}
      </span>
    </div>
  );
}

function SubRow({ sub, first, onOpen }: { sub: Subscription; first: boolean; onOpen: () => void }) {
  const { t, prev, today } = useCycle(sub);
  const active = sub.status === 'active';
  const days = diffDays(today, sub.nextRenewalLocalDate);
  return (
    <button type="button" onClick={onOpen} className="relative flex w-full items-center gap-3 px-card py-3 text-left transition-colors hover:bg-subtle/50">
      {!first && <span className="absolute top-0 right-0 left-[68px] h-px bg-line" aria-hidden />}
      <SubscriptionIcon name={sub.name} category={sub.category} dim={!active} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className={cx('truncate text-body font-medium', active ? 'text-fg' : 'text-fg-2')}>{sub.name}</span>
          {active && sub.decisionState !== 'keep' && <DecisionBadge state={sub.decisionState} />}
        </div>
        <p className="num truncate text-caption text-fg-3">
          {!active
            ? `${STATUS_LABEL[sub.status]} · 原定 ${fmtDate(sub.nextRenewalLocalDate, today)}`
            : sub.autoRenew
              ? `${fmtRelativeDays(days)}续费 · ${fmtDate(sub.nextRenewalLocalDate, today)}`
              : `手动续费 · ${CATEGORY_LABEL[sub.category]}`}
        </p>
        {active && sub.autoRenew && prev && <CycleProgress prev={prev} next={sub.nextRenewalLocalDate} today={today} className="mt-2" />}
      </div>
      {t && <PerCycle t={t} muted={!active} />}
    </button>
  );
}

/**
 * The card layout, like the usage tab's plan cards. Only an active, auto-renewing plan has a cycle to
 * draw: its ring fills toward renewal (as CycleProgress) with the days left inside, orange from 3 days
 * out. Manual, paused and canceled plans show their service's mark (or category icon) instead of a made-up cycle.
 */
function SubCard({ sub, onOpen }: { sub: Subscription; onOpen: () => void }) {
  const { t, prev, today } = useCycle(sub);
  const active = sub.status === 'active';
  const cycle = active && sub.autoRenew && prev ? cycleProgress(prev, sub.nextRenewalLocalDate, today) : null;
  const next = fmtDate(sub.nextRenewalLocalDate, today);
  const status = !active
    ? `${STATUS_LABEL[sub.status]} · 原定 ${next}`
    : !sub.autoRenew
      ? `手动续费 · ${CATEGORY_LABEL[sub.category]}`
      : cycle
        ? `${next}续费`
        : `${fmtRelativeDays(diffDays(today, sub.nextRenewalLocalDate))}续费 · ${next}`;
  return (
    <li className="flex min-w-0">
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full min-w-0 flex-col rounded-lg border border-line bg-surface p-3.5 text-left shadow-card transition-colors hover:bg-subtle/50"
      >
        <div className="flex w-full items-start justify-between gap-2">
          {cycle ? (
            <RingMeter
              value={cycle.frac}
              size={44}
              stroke={4}
              arc={cycle.soon ? 'text-warn' : 'text-fg-2'}
              label={cycle.left === 0 ? '今天续费' : `本期还剩 ${cycle.left} 天`}
            >
              {cycle.left === 0 ? (
                <span className="text-[11px] font-semibold text-warn">今天</span>
              ) : (
                <span className={cx('num flex flex-col items-center leading-none', cycle.soon ? 'text-warn' : 'text-fg')}>
                  <span className="text-[14px] font-semibold">{cycle.left}</span>
                  <span className="mt-0.5 text-[8px] font-medium opacity-80">天</span>
                </span>
              )}
            </RingMeter>
          ) : (
            <SubscriptionIcon name={sub.name} category={sub.category} dim={!active} />
          )}
          {t && <PerCycle t={t} muted={!active} />}
        </div>
        <div className="mt-2.5 flex w-full min-w-0 items-center gap-1.5">
          <span className={cx('truncate text-body font-medium', active ? 'text-fg' : 'text-fg-2')}>{sub.name}</span>
          {active && sub.decisionState !== 'keep' && <DecisionBadge state={sub.decisionState} />}
        </div>
        <p className={cx('num w-full truncate text-micro', cycle?.soon ? 'text-warn' : 'text-fg-3')}>{status}</p>
      </button>
    </li>
  );
}

/** Active recurring spend, normalised to one month, in the display currency when possible. */
function StatsStrip() {
  const { data, settings, today } = useStore();
  const subs = useLiveSubscriptions();
  const stats = useMemo(() => {
    const recurring = subs.filter((x) => x.status === 'active' && x.autoRenew && x.decisionState !== 'cancel_confirmed');
    const monthly = recurring
      .map((x) => currentTerm(x, data.terms, today))
      .filter((t): t is SubscriptionTerm => !!t)
      .map((t) => ({ currency: t.currency, amountMinor: Math.round((t.amountMinor * (365.2425 / 12)) / approxCycleDays(t.cycleUnit, t.cycleInterval)) }));
    const conv = convertTotals(monthly, settings.displayCurrency, data.fxRates, today);
    const next = [...recurring].sort((a, b) => a.nextRenewalLocalDate.localeCompare(b.nextRenewalLocalDate))[0];
    return { count: recurring.length, conv, next };
  }, [subs, data.terms, data.fxRates, settings.displayCurrency, today]);

  return (
    <Card className="grid grid-cols-[1.35fr_1fr] divide-x divide-line">
      <div className="min-w-0 px-card py-3">
        <p className="text-micro text-fg-3">折合每月</p>
        <div className="mt-0.5 flex items-baseline gap-1">
          {!stats.conv.complete && stats.conv.partialConvertedMinor === 0 ? (
            // Nothing could be converted: show the original currency, never "≈ 0".
            stats.conv.unconvertedTotals[0] && <Amount minor={stats.conv.unconvertedTotals[0].amountMinor} currency={stats.conv.unconvertedTotals[0].currency} size="title" />
          ) : (
            <>
              <span className="text-caption text-fg-3">≈</span>
              <Amount minor={stats.conv.partialConvertedMinor} currency={settings.displayCurrency} size="title" />
            </>
          )}
        </div>
        <p className={cx('num truncate text-micro', stats.conv.complete ? 'text-fg-3' : 'text-warn')}>
          {stats.conv.complete
            ? `${stats.count} 个自动续费订阅`
            : stats.conv.partialConvertedMinor === 0
              ? `${stats.conv.unconvertedTotals.length > 1 ? `另有 ${stats.conv.unconvertedTotals.slice(1).map((u) => fmtMoney(u.amountMinor, u.currency)).join(' + ')} · ` : ''}缺汇率，未折算`
              : `另有 ${stats.conv.unconvertedTotals.map((u) => fmtMoney(u.amountMinor, u.currency)).join(' + ')} 未折算`}
        </p>
      </div>
      <div className="min-w-0 px-card py-3">
        <p className="text-micro text-fg-3">下次续费</p>
        {stats.next ? (
          <>
            <p className="num mt-0.5 text-[22px] leading-7 font-semibold tracking-[-0.02em] text-fg">{fmtDate(stats.next.nextRenewalLocalDate, today)}</p>
            <p className="truncate text-micro text-fg-3">{stats.next.name}</p>
          </>
        ) : (
          <p className="mt-0.5 text-title text-fg-3">—</p>
        )}
      </div>
    </Card>
  );
}

function TemplatePicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (t: SubscriptionTemplate) => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="选择模板">
      <p className="mb-3 text-caption text-fg-3">价格为参考价，添加前可修改。</p>
      <div className="grid grid-cols-2 gap-2">
        {SUBSCRIPTION_TEMPLATES.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => onPick(t)}
            className="flex flex-col items-start gap-1 rounded-md border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-subtle/50"
          >
            <SubscriptionIcon name={`${t.name} ${t.vendor}`} category={t.category} size="sm" />
            <span className="mt-1 w-full truncate text-body font-medium text-fg">{t.name}</span>
            <span className="num text-caption text-fg-3">
              {t.amountMinor > 0 ? `${fmtMoney(t.amountMinor, t.currency, { compact: true })} ${fmtCycle(t.cycleUnit, t.cycleInterval)}` : '自定义金额'}
            </span>
            <span className="text-micro text-fg-3">{t.autoRenew ? t.vendor : `${t.vendor} · 按量`}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
