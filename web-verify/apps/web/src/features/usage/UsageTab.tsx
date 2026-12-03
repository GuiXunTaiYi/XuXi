import {
  assignUsageItem,
  costByPeriod,
  formatMicroUsd,
  coverageRatio,
  formatTokenCount,
  itemTokenTotal,
  type SubscriptionUsageSummary,
  type UsageSummary,
} from '@subpulse/core';
import { ArrowRight, Check, Globe, HelpCircle, Laptop, RotateCcw, Tablet } from 'lucide-react';
import { useMemo, useState } from 'react';
import { COVERAGE_META, CoverageBadge, MockPill, Notice } from '../../components/domain';
import { Badge, Button, Card, Divided, EmptyState, IconTile, PageHeader, ProgressBar, Segmented, SectionHeader, Sheet } from '../../components/ui';
import { SubscriptionIcon, UsdAmount, ValueBar } from '../../components/visual';
import { useActions } from '../../lib/actions';
import { cx, fmtAgo } from '../../lib/format';
import { useLiveSubscriptions } from '../../lib/selectors';
import type { UsageScenarioId } from '../../lib/state';
import { useStore } from '../../lib/store';
import { SCENARIO_META } from '../../lib/usageScenarios';
import { HeaderArt } from '../../components/HeaderArt';
import { useQuotaFeed } from '../../lib/quotaFeed';
import { QuotaView } from './QuotaView';
import { groupUnassigned, useUsageModel, type UnassignedGroup } from './useUsageModel';

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Share of priced usage that is attributed to a subscription. */
const assignedShare = (s: UsageSummary) => (s.observedCostMicroUsd > 0 ? (s.observedCostMicroUsd - s.unassignedCostMicroUsd) / s.observedCostMicroUsd : 1);

function verdict(s: SubscriptionUsageSummary): { text: string; tone: 'positive' | 'warning' | 'neutral' } {
  if (!s.verdictAllowed) return { text: '暂不下结论', tone: 'neutral' };
  if (s.valueRatio === null) return { text: '无法比较', tone: 'neutral' };
  if (s.valueRatio >= 1) return { text: '物有所值', tone: 'positive' };
  if (s.valueRatio >= 0.4) return { text: '基本持平', tone: 'neutral' };
  return { text: '用量偏低', tone: 'warning' };
}

export function UsageTab() {
  const { data, nowMs } = useStore();
  const actions = useActions();
  const subsAll = useLiveSubscriptions();
  const { scenario, items, summary, summarize } = useUsageModel();
  const quotaFeed = useQuotaFeed();
  const [view, setView] = useState<'quota' | 'usage'>('quota');
  const [claim, setClaim] = useState<UnassignedGroup | null>(null);
  const groups = useMemo(() => groupUnassigned(items), [items]);
  const hasClaims = Object.keys(data.usage.assignments[scenario.id] ?? {}).length > 0;
  const subsWithUsage = summary.perSubscription.filter((s) => s.itemCount > 0);
  const covTone = summary.coverage >= 0.9 ? 'positive' : summary.coverage >= 0.7 ? 'warning' : 'danger';
  const fee = subsWithUsage.reduce((acc, s) => acc + (s.periodFeeMicroUsd ?? 0), 0);
  const feeMissing = subsWithUsage.filter((s) => s.periodFeeMicroUsd === null).length;
  const attributed = summary.observedCostMicroUsd - summary.unassignedCostMicroUsd;

  return (
    <div className="flex flex-col gap-section px-page pt-3 pb-6">
      <PageHeader
        eyebrow={
          <span className="inline-flex items-center gap-1.5">
            V2 交互预演 <MockPill />
          </span>
        }
        title="用量"
        art={<HeaderArt page="usage" />}
        action={
          view === 'usage' &&
          hasClaims && (
            <Button size="sm" variant="ghost" onClick={() => actions.resetUsage(scenario.id)}>
              <RotateCcw size={13} aria-hidden /> 重置认领
            </Button>
          )
        }
      />

      <Segmented<'quota' | 'usage'>
        label="视图"
        value={view}
        onChange={setView}
        options={[
          { value: 'quota', label: '剩余额度' },
          { value: 'usage', label: '用量' },
        ]}
      />

      {view === 'quota' && <QuotaView quotas={quotaFeed.readings} />}

      {view === 'usage' && (
        <>
          {/* Headline */}
          <Card className="overflow-hidden">
            <div className="px-card pt-card pb-3">
              <div className="flex items-center justify-between">
                <h2 className="text-caption font-medium text-fg-2">近 {summary.windowDays} 天已观测用量估值</h2>
                <span className="text-micro text-fg-3">API 等价价</span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <UsdAmount micro={summary.observedCostMicroUsd} size="display" />
                <span className="num text-caption text-fg-3">{formatTokenCount(summary.totalTokens)} tokens</span>
              </div>
              {summary.unpricedItemCount > 0 && <p className="num mt-0.5 text-caption text-warn">另有 {summary.unpricedItemCount} 条未计价，未计入估值</p>}

              <div className="mt-4 flex items-center gap-3">
                <span className="w-[52px] shrink-0 text-caption text-fg-2">数据覆盖</span>
                <ProgressBar value={summary.coverage} tone={covTone} />
                <span className={cx('num w-[38px] shrink-0 text-right text-caption font-semibold', covTone === 'positive' ? 'text-pos' : covTone === 'warning' ? 'text-warn' : 'text-danger')}>
                  {pct(summary.coverage)}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <span className="w-[52px] shrink-0 text-caption text-fg-2">已归属</span>
                <ProgressBar value={assignedShare(summary)} />
                <span className="num w-[38px] shrink-0 text-right text-caption font-semibold text-fg">{pct(assignedShare(summary))}</span>
              </div>
              {summary.coverage < 0.9 && (
                <div className="mt-3">
                  <Notice tone="danger">覆盖不足：缺失时段的用量是「未知」，不是 0。此时不提供留/退建议。</Notice>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 divide-x divide-line border-t border-line">
              <div className="px-card py-3">
                <p className="text-micro text-fg-3">已归属估值</p>
                <UsdAmount micro={attributed} size="title" />
              </div>
              <div className="px-card py-3">
                <p className="text-micro text-fg-3">同期订阅费（约）</p>
                <UsdAmount micro={fee} size="title" muted />
                {feeMissing > 0 && <p className="text-micro text-warn">不含 {feeMissing} 项缺汇率的订阅费</p>}
              </div>
            </div>
          </Card>

          {/* Unassigned */}
          {groups.length > 0 && (
            <section>
              <SectionHeader title="待认领用量" meta={`${groups.length} 组`} />
              <Card>
                <Divided inset={60}>
                  {groups.map((g) => (
                    <div key={g.key} className="flex items-center gap-3 px-card py-3">
                      <IconTile tone="info" size={32}>
                        <HelpCircle size={16} />
                      </IconTile>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-body font-medium text-fg">{g.provider}</p>
                        <p className="num truncate text-caption text-fg-3">
                          <span className="font-mono">{g.servedModel}</span> · {g.accountRef} · {g.deviceLabels.join('、')}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <UsdAmount micro={g.costMicroUsd} />
                        <Button size="sm" variant="primary" onClick={() => setClaim(g)}>
                          认领
                        </Button>
                      </div>
                    </div>
                  ))}
                </Divided>
              </Card>
            </section>
          )}

          {/* Per subscription */}
          <section>
            <SectionHeader
              title="订阅对比"
              meta={
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-[10px] w-[2px] rounded-full bg-info" aria-hidden /> 订阅费
                </span>
              }
            />
            <Card>
              {subsWithUsage.length === 0 ? (
                <EmptyState title="暂无已归属的用量" />
              ) : (
                <Divided inset={68}>
                  {subsWithUsage.map((s) => {
                    const v = verdict(s);
                    const sub = subsAll.find((x) => x.id === s.subscriptionId);
                    return (
                      <div key={s.subscriptionId} className="flex items-start gap-3 px-card py-3.5">
                        {sub ? <SubscriptionIcon name={sub.name} category={sub.category} /> : <span className="w-10" />}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-body font-medium text-fg">{s.name}</span>
                            <Badge tone={v.tone}>{v.text}</Badge>
                          </div>
                          <div className="mt-2">
                            <ValueBar observed={s.observedCostMicroUsd} fee={s.periodFeeMicroUsd} dim={!s.verdictAllowed} />
                          </div>
                          <p className="num mt-1.5 text-caption text-fg-2">
                            {formatMicroUsd(s.observedCostMicroUsd)}
                            <span className="text-fg-3"> / ≈{s.periodFeeMicroUsd === null ? '—' : formatMicroUsd(s.periodFeeMicroUsd)}</span>
                            {s.valueRatio !== null && <span className="font-semibold text-fg"> · {s.valueRatio.toFixed(1)}×</span>}
                            {s.unpricedItemCount > 0 && <span className="text-warn"> · {s.unpricedItemCount} 条未计价</span>}
                          </p>
                          {!s.verdictAllowed && <p className="mt-0.5 text-micro text-fg-3">{s.verdictBlockers.join('；')}</p>}
                        </div>
                      </div>
                    );
                  })}
                </Divided>
              )}
            </Card>
          </section>

          {/* Sources */}
          <section>
            <SectionHeader title="数据来源" meta={`${scenario.sources.length} 个`} />
            <Card>
              <Divided inset={60}>
                {scenario.sources.map((s) => {
                  const meta = COVERAGE_META[s.status];
                  const own = coverageRatio([s], scenario.windowStartUtc, scenario.windowEndUtc);
                  const tone = meta.tone === 'danger' ? 'danger' : meta.tone === 'warning' ? 'warning' : meta.tone === 'positive' ? 'positive' : meta.tone === 'info' ? 'info' : 'neutral';
                  return (
                    <div key={s.sourceId} className="flex items-start gap-3 px-card py-3.5">
                      <IconTile tone={tone}>{s.deviceLabel.includes('网页') ? <Globe size={16} /> : s.deviceLabel.includes('iPad') ? <Tablet size={16} /> : <Laptop size={16} />}</IconTile>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-body font-medium text-fg">{s.deviceLabel}</span>
                          <CoverageBadge status={s.status} />
                        </div>
                        <p className="mt-0.5 text-caption text-fg-2">{s.statusDetail}</p>
                        <div className="mt-2 flex items-center gap-2">
                          <ProgressBar value={own} tone={tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : 'neutral'} />
                          <span className="num w-[34px] shrink-0 text-right text-micro text-fg-3">{pct(own)}</span>
                        </div>
                        <p className="num mt-1 text-micro text-fg-3">{s.status === 'known_gap' ? '从未成功覆盖' : `上次同步 ${fmtAgo(s.lastSuccessAtUtc, nowMs)}`}</p>
                      </div>
                    </div>
                  );
                })}
              </Divided>
            </Card>
            <p className="mt-2 px-1 text-micro text-fg-3">
              {(['sync_stalled', 'known_gap', 'observed_zero'] as const).map((k) => COVERAGE_META[k].label).join('、')}均单独标注，绝不合并为「0 消耗」。
            </p>
          </section>

          {/* Models */}
          <section>
            <SectionHeader title="模型明细" />
            <Card>
              <ModelTable items={items} />
            </Card>
          </section>
        </>
      )}

      <section>
        <SectionHeader title="演示场景" />
        <Segmented<UsageScenarioId>
          label="Mock 场景"
          value={scenario.id}
          onChange={(v) => actions.setScenario(v)}
          options={SCENARIO_META.map((m) => ({ value: m.id, label: m.label, title: m.description }))}
        />
        <p className="mt-2 px-1 text-caption text-fg-3">{scenario.description}</p>
      </section>

      <ClaimSheet
        group={claim}
        onClose={() => setClaim(null)}
        summary={summary}
        summarize={summarize}
        items={items}
        periodLabels={scenario.periodLabels}
        onConfirm={(subId) => {
          if (!claim) return;
          actions.assignUsage(
            scenario.id,
            claim.items.map((i) => i.id),
            subId,
          );
          setClaim(null);
        }}
      />
    </div>
  );
}

function ModelTable({ items }: { items: ReturnType<typeof useUsageModel>['items'] }) {
  const subs = useLiveSubscriptions();
  const rows = useMemo(() => {
    const m = new Map<string, { key: string; model: string; provider: string; tokens: bigint; cost: number; unpriced: boolean; upstream: boolean; subId: string | null }>();
    for (const it of items) {
      const key = `${it.provider}|${it.servedModel}|${it.accountRef}`;
      const r = m.get(key) ?? { key, model: it.servedModel, provider: it.provider, tokens: 0n, cost: 0, unpriced: false, upstream: false, subId: it.assignedSubscriptionId ?? null };
      r.tokens += itemTokenTotal(it);
      if (it.pricingStatus === 'unpriced' || it.estimatedCostMicroUsd == null) r.unpriced = true;
      else r.cost += it.estimatedCostMicroUsd;
      if (it.pricingStatus === 'upstream_reported') r.upstream = true;
      m.set(key, r);
    }
    return [...m.values()].sort((a, b) => b.cost - a.cost);
  }, [items]);
  const max = Math.max(1, ...rows.map((r) => r.cost));
  return (
    <Divided inset={16}>
      {rows.map((r) => (
        <div key={r.key} className="flex flex-col gap-1.5 px-card py-3">
          <div className="flex items-baseline gap-3">
            <p className="min-w-0 flex-1 truncate font-mono text-caption text-fg">{r.model}</p>
            {r.unpriced ? <span className="text-caption text-warn">未计价</span> : <UsdAmount micro={r.cost} />}
          </div>
          {!r.unpriced && (
            <div className="h-[3px] w-full rounded-full bg-subtle" aria-hidden>
              <div className="h-full rounded-full bg-fg-2" style={{ width: `${(r.cost / max) * 100}%` }} />
            </div>
          )}
          <p className="num truncate text-micro text-fg-3">
            {r.provider} → {r.subId ? (subs.find((s) => s.id === r.subId)?.name ?? '—') : '待认领'} · {formatTokenCount(r.tokens)} tokens
            {r.upstream && ' · 上游报价'}
          </p>
        </div>
      ))}
    </Divided>
  );
}

function ClaimSheet({
  group,
  onClose,
  onConfirm,
  summary,
  summarize,
  items,
  periodLabels,
}: {
  group: UnassignedGroup | null;
  onClose: () => void;
  onConfirm: (subscriptionId: string) => void;
  summary: UsageSummary;
  summarize: (items: ReturnType<typeof useUsageModel>['items']) => UsageSummary;
  items: ReturnType<typeof useUsageModel>['items'];
  periodLabels: string[];
}) {
  const subs = useLiveSubscriptions().filter((s) => s.status === 'active');
  const [target, setTarget] = useState<string | null>(null);

  const preview = useMemo(() => {
    if (!group || !target) return null;
    let next = items;
    for (const it of group.items) next = assignUsageItem(next, it.id, target);
    const after = summarize(next);
    const before = summary.perSubscription.find((s) => s.subscriptionId === target);
    const afterSub = after.perSubscription.find((s) => s.subscriptionId === target);
    const weeksBefore = costByPeriod(items, target, periodLabels);
    const weeksAfter = costByPeriod(next, target, periodLabels);
    return { after, before, afterSub, weeksBefore, weeksAfter };
  }, [group, target, items, summarize, summary, periodLabels]);

  const max = preview ? Math.max(1, ...preview.weeksAfter.map((w) => w.costMicroUsd)) : 1;

  return (
    <Sheet
      open={!!group}
      onClose={() => {
        setTarget(null);
        onClose();
      }}
      tall
      title="认领用量"
      footer={
        <Button
          variant="primary"
          block
          disabled={!target}
          onClick={() => {
            if (target) onConfirm(target);
            setTarget(null);
          }}
        >
          <Check size={16} aria-hidden /> 确认归属
        </Button>
      }
    >
      {group && (
        <div className="flex flex-col gap-section">
          <Card className="p-card">
            <p className="text-body font-medium text-fg">
              {group.provider} · <span className="font-mono text-caption">{group.servedModel}</span>
            </p>
            <p className="num text-caption text-fg-3">
              账号 {group.accountRef} · {group.deviceLabels.join('、')} · {group.items.length} 周 · {formatMicroUsd(group.costMicroUsd)}
            </p>
          </Card>

          <div>
            <p className="mb-2 px-1 text-caption text-fg-2">归属到哪个订阅？</p>
            <div role="radiogroup" aria-label="选择订阅" className="flex flex-col gap-1.5">
              {subs.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={target === s.id}
                  onClick={() => setTarget(s.id)}
                  className={cx(
                    'flex h-11 items-center justify-between rounded-md border px-3 text-left text-body transition-colors',
                    target === s.id ? 'border-accent bg-subtle text-fg' : 'border-line text-fg-2 hover:border-line-strong',
                  )}
                >
                  <span className="truncate">{s.name}</span>
                  {target === s.id && <Check size={16} aria-hidden />}
                </button>
              ))}
            </div>
          </div>

          {preview && (
            <div className="flex flex-col gap-3">
              <p className="px-1 text-caption text-fg-2">归属后近 4 周预览</p>
              <Card className="p-card">
                <div className="flex h-28 items-end gap-3" aria-label="每周估值对比">
                  {preview.weeksAfter.map((w, i) => {
                    const b = preview.weeksBefore[i]!;
                    return (
                      <div key={w.periodLabel} className="flex flex-1 flex-col items-center gap-1">
                        <div className="relative flex h-20 w-full items-end justify-center">
                          <div className="w-5 rounded-t-sm bg-info/30" style={{ height: `${(w.costMicroUsd / max) * 100}%` }} title={`归属后 ${formatMicroUsd(w.costMicroUsd)}`} />
                          <div className="absolute bottom-0 w-5 rounded-t-sm bg-accent" style={{ height: `${(b.costMicroUsd / max) * 100}%` }} title={`归属前 ${formatMicroUsd(b.costMicroUsd)}`} />
                        </div>
                        <span className="num text-[10px] text-fg-3">{w.periodLabel}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-2 flex items-center gap-3 text-micro text-fg-3">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm bg-accent" /> 归属前
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm bg-info/30" /> 新增部分
                  </span>
                </div>
              </Card>
              <Card>
                <Divided inset={16}>
                  <Delta label="该订阅估值" before={formatMicroUsd(preview.before?.observedCostMicroUsd ?? 0)} after={formatMicroUsd(preview.afterSub?.observedCostMicroUsd ?? 0)} />
                  <Delta
                    label="估值 / 订阅费"
                    before={preview.before?.valueRatio != null ? `${preview.before.valueRatio.toFixed(2)}×` : '—'}
                    after={preview.afterSub?.valueRatio != null ? `${preview.afterSub.valueRatio.toFixed(2)}×` : '—'}
                  />
                  <Delta label="待认领条目" before={String(summary.unassignedItems.length)} after={String(preview.after.unassignedItems.length)} />
                  <Delta label="用量归属覆盖率" before={pct(assignedShare(summary))} after={pct(assignedShare(preview.after))} />
                  <Delta label="数据源覆盖" before={pct(summary.coverage)} after={pct(preview.after.coverage)} />
                </Divided>
              </Card>
              {preview.afterSub && !preview.afterSub.verdictAllowed && (
                <p className="px-1 text-micro text-fg-3">归属后仍暂不下结论：{preview.afterSub.verdictBlockers.join('；')}</p>
              )}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

function Delta({ label, before, after }: { label: string; before: string; after: string }) {
  const changed = before !== after;
  return (
    <div className="flex items-center justify-between gap-3 px-card py-2.5">
      <span className="text-caption text-fg-3">{label}</span>
      <span className="num inline-flex items-center gap-1.5 text-body">
        <span className={changed ? 'text-fg-3' : 'text-fg'}>{before}</span>
        {changed && (
          <>
            <ArrowRight size={12} className="text-fg-3" aria-hidden />
            <span className="font-medium text-fg">{after}</span>
          </>
        )}
      </span>
    </div>
  );
}
