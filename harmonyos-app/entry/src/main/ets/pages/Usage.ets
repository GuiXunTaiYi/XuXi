import { QuotaLayout } from '../core/layouts';
import { RingMeter } from '../components/RingMeter';
import { Ledger } from '../data/Store';
import { SourceCoverage, Subscription } from '../core/types';
import { UsageScenarioId, MockUsage, buildMockQuotas, buildMockUsage } from '../core/mockUsage';
import {
  QuotaAssessment, QuotaWindowKind, assessQuota, compareQuotaUrgency, demoQuotaPeriodKey, isAllowedQuotaWindow
} from '../core/quota';
import {
  UsageSummary, SubscriptionUsageSummary, WeeklyUsageRow, WeeklyQuotaStatus, coverageRatio,
  formatMicroUsd, formatTokenCount, itemTokenTotal, summarizeUsage, summarizeWeeklyUsage, weeklyQuotaStatus
} from '../core/usage';
import { Palette, LIGHT, Radius, Spacing, body, caption, cardTitle, display, micro } from '../theme/Tokens';
import { Season } from '../core/season';
import {
  RelayConnectionState, RelayDailyUsage, RelayProviderUsage, RelayQuotaView, RelaySource, RelayUsageDays, RelayWeekly,
  aggregateRelayByProvider, formatLiveCostCompact, primaryRelaySource,
  relayCoverageLabel, relaySourceNotice, relaySyncErrorMessage, relayUtcMs
} from '../core/relayParse';
import { HeaderArt } from '../components/HeaderArt';
import {
  AmountText, SubscriptionIcon, IconTile, MockTag, NoticeBox, ProgressTrack, SegmentedBar,
  SegmentedOption, StatusBadge, UiTone, ValueCompareBar, cardShadow, coverageLabel, coverageTone,
  fmtAgo, fmtInstantShort, fmtSoon, line
} from '../components/Ui';

export const SCENARIOS: UsageScenarioId[] = ['normal', 'stalled', 'unassigned', 'unpriced'];
const VIEW_OPTIONS: SegmentedOption[] = [
  { value: 'quota', label: '剩余额度' },
  { value: 'usage', label: '用量' }
];
const LIVE_WINDOW_OPTIONS: SegmentedOption[] = [
  { value: '1', label: '今天' },
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' }
];
const SCENARIO_OPTIONS: SegmentedOption[] = [
  { value: 'normal', label: '正常' },
  { value: 'stalled', label: '停滞' },
  { value: 'unassigned', label: '待认领' },
  { value: 'unpriced', label: '未计价' }
];

function scenarioDesc(id: UsageScenarioId): string {
  switch (id) {
    case 'stalled': return '某台电脑长时间未同步，覆盖不足时不给留/退建议，且过时或已重置的额度不沿用旧数字。';
    case 'unassigned': return '发现未绑定订阅的 CLI 账号用量，可手动归属。';
    case 'unpriced': return '存在暂无公开定价的模型，只统计可计价部分。';
    default: return '所有已接入桌面 CLI 同步健康，近 28 天覆盖完整。';
  }
}

function liveCountRatio(count: string, maximum: string): number {
  const max = BigInt(maximum);
  return max === 0n ? 0 : Number(BigInt(count) * 10000n / max) / 10000;
}

function maxDailyTokens(daily: RelayDailyUsage[]): string {
  let max = 0n;
  for (const item of daily) {
    const tokens = BigInt(item.totals.total_tokens);
    if (tokens > max) max = tokens;
  }
  return max.toString();
}

function liveDayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

function liveCoverageRatio(source: RelaySource | undefined, window: RelayWeekly): number {
  if (!source?.coverage_start_utc || !source.coverage_end_utc || source.coverage_flags.includes('known_gap')) return -1;
  const start = relayUtcMs(window.from);
  const end = relayUtcMs(window.to);
  if (end <= start) return -1;
  const overlap = Math.min(end, relayUtcMs(source.coverage_end_utc)) - Math.max(start, relayUtcMs(source.coverage_start_utc));
  return Math.max(0, overlap) / (end - start);
}

/** One plan limit on screen: a demo subscription's limit or a Relay quota pool. */
interface QuotaTile {
  key: string;
  periodKey: string;
  ended: boolean;
  name: string;
  windowLabel: string;
  fraction: number | null;
  state: 'ok' | 'runs_out' | 'exhausted' | 'unknown';
  resetAtUtc: string;
  runsOutAtUtc: string | null;
  unknownText: string;
  fiveHour?: QuotaAssessment;
}

export interface ClaimOption {
  accountRef: string;
  provider: string;
  servedModel: string;
  devices: string;
  items: number;
  costMicroUsd: number;
  tokenLabel: string;
}

export interface ModelRow {
  key: string;
  model: string;
  provider: string;
  tokens: bigint;
  cost: number;
  unpriced: boolean;
  upstream: boolean;
  subId: string;
}

export interface QuotaRowItem {
  subscription: Subscription;
  periodKey: string;
  lead: QuotaAssessment;
  fiveHour?: QuotaAssessment;
}

export interface UsageView {
  example: MockUsage;
  summary: UsageSummary;
  claims: ClaimOption[];
  models: ModelRow[];
  maxModelCost: number;
  weekly: WeeklyUsageRow[];
  weeklyCoverage: number;
  quotaStatus: WeeklyQuotaStatus;
  quotaRows: QuotaRowItem[];
  quotaRestNames: string[];
  quotaLatestObservedUtc: string;
  nowMs: number;
}

export function usageView(value: Ledger, now: number, today: string): UsageView {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const example = buildMockUsage(value.usageScenario, safeNow);
  for (const item of example.items) {
    const claim = value.claims.find((entry) =>
      entry.accountRef === item.accountRef && (!entry.scenario || entry.scenario === value.usageScenario));
    if (claim && value.book.subscriptions.some((sub) => sub.id === claim.subscriptionId && !sub.deletedAtUtc)) {
      item.assignedSubscriptionId = claim.subscriptionId;
    }
  }
  for (const src of example.sources) {
    if (src.status === 'unassigned_usage' && !example.items.some((item) =>
      item.deviceLabels.includes(src.deviceLabel) && !item.assignedSubscriptionId)) {
      src.status = 'healthy';
      src.statusDetail = '该设备的模拟用量已归属';
    }
  }
  const summary = summarizeUsage({
    sources: example.sources, items: example.items, windowStartUtc: example.start,
    windowEndUtc: example.end, subscriptions: value.book.subscriptions, terms: value.book.terms,
    fxRates: value.book.fxRates, todayLocalDate: today
  });
  const claims: ClaimOption[] = [];
  const seen = new Set<string>();
  for (const entry of summary.unassignedItems) {
    if (seen.has(entry.accountRef)) continue;
    seen.add(entry.accountRef);
    const groupItems = summary.unassignedItems.filter((item) => item.accountRef === entry.accountRef);
    const tokens = groupItems.reduce((total, item) => total + itemTokenTotal(item), 0n);
    const cost = groupItems.reduce((total, item) => total + (item.estimatedCostMicroUsd ?? 0), 0);
    claims.push({
      accountRef: entry.accountRef,
      provider: entry.provider,
      servedModel: entry.servedModel,
      devices: entry.deviceLabels.join('、'),
      items: groupItems.length,
      costMicroUsd: cost,
      tokenLabel: formatTokenCount(tokens)
    });
  }

  const modelMap = new Map<string, ModelRow>();
  for (const it of example.items) {
    const key = `${it.provider}|${it.servedModel}|${it.accountRef}`;
    let r = modelMap.get(key);
    if (!r) {
      r = {
        key: key, model: it.servedModel, provider: it.provider, tokens: 0n, cost: 0,
        unpriced: false, upstream: false, subId: it.assignedSubscriptionId ?? ''
      };
      modelMap.set(key, r);
    }
    r.tokens += itemTokenTotal(it);
    if (it.pricingStatus === 'unpriced' || it.estimatedCostMicroUsd === null || it.estimatedCostMicroUsd === undefined) {
      r.unpriced = true;
    } else {
      r.cost += it.estimatedCostMicroUsd;
    }
    if (it.pricingStatus === 'upstream_reported') r.upstream = true;
  }
  const models: ModelRow[] = [];
  let maxModelCost = 1;
  modelMap.forEach((row: ModelRow) => {
    if (row.cost > maxModelCost) maxModelCost = row.cost;
    models.push(row);
  });
  models.sort((a, b) => b.cost - a.cost);

  // Plan quota view: weekly/monthly windows only.
  // Deduplicate by (subscriptionId, window) keeping the latest valid observation first, then rank by urgency.
  const activeSubs = value.book.subscriptions.filter((s) => !s.deletedAtUtc && s.status === 'active');
  const activeById = new Map<string, Subscription>();
  for (const sub of activeSubs) activeById.set(sub.id, sub);
  const rawQuotas = buildMockQuotas(value.usageScenario, activeSubs, safeNow, true, value.dismissedQuotas);
  const latestBySubWindow = new Map<string, QuotaAssessment>();
  for (const q of rawQuotas) {
    const sub = activeById.get(q.subscriptionId);
    if (!sub) continue;
    const assessed = assessQuota(q, safeNow);
    const key = `${sub.id}|${q.window}`;
    const prev = latestBySubWindow.get(key);
    if (!prev) {
      latestBySubWindow.set(key, assessed);
    } else {
      const prevValid = prev.unknownReason !== 'invalid';
      const curValid = assessed.unknownReason !== 'invalid';
      const prevObs = Date.parse(prev.reading.observedAtUtc);
      const curObs = Date.parse(assessed.reading.observedAtUtc);
      if ((curValid && !prevValid) || (curValid === prevValid && Number.isFinite(curObs) && (!Number.isFinite(prevObs) || curObs >= prevObs))) {
        latestBySubWindow.set(key, assessed);
      }
    }
  }

  const quotaBySub = new Map<string, QuotaRowItem>();
  let latestMs = -1;
  let latestUtc = '';
  latestBySubWindow.forEach((assessed: QuotaAssessment) => {
    const sub = activeById.get(assessed.reading.subscriptionId);
    if (!sub) return;
    if (!isAllowedQuotaWindow(assessed.reading.window)) return;
    const existing = quotaBySub.get(sub.id);
    if (!existing || compareQuotaUrgency(assessed, existing.lead) < 0) {
      quotaBySub.set(sub.id, {
        subscription: sub, periodKey: demoQuotaPeriodKey(value.usageScenario, assessed.reading),
        lead: assessed, fiveHour: latestBySubWindow.get(sub.id + '|five_hour')
      });
    }
    if (assessed.unknownReason !== 'invalid') {
      const obsMs = Date.parse(assessed.reading.observedAtUtc);
      if (Number.isFinite(obsMs) && obsMs <= safeNow + 5 * 60_000 && obsMs > latestMs) {
        latestMs = obsMs;
        latestUtc = assessed.reading.observedAtUtc;
      }
    }
  });
  const quotaRows: QuotaRowItem[] = [];
  quotaBySub.forEach((row: QuotaRowItem) => {
    quotaRows.push(row);
  });
  quotaRows.sort((a, b) => compareQuotaUrgency(a.lead, b.lead));
  const quotaRestNames = activeSubs
    .filter((s) => !quotaBySub.has(s.id))
    .map((s) => s.name);

  const weekStart = new Date(safeNow - 7 * 86400000).toISOString();
  return {
    example: example,
    summary: summary,
    claims: claims,
    models: models,
    maxModelCost: maxModelCost,
    weekly: summarizeWeeklyUsage(example.items, safeNow),
    weeklyCoverage: coverageRatio(example.sources, weekStart, example.end),
    quotaStatus: weeklyQuotaStatus(example.codexWeeklyQuota, safeNow),
    quotaRows: quotaRows,
    quotaRestNames: quotaRestNames,
    quotaLatestObservedUtc: latestUtc,
    nowMs: safeNow
  };
}

function verdictText(s: SubscriptionUsageSummary): string {
  if (!s.verdictAllowed) return '暂不下结论';
  if (s.valueRatio === null) return '无法比较';
  if (s.valueRatio >= 1) return '物有所值';
  if (s.valueRatio >= 0.4) return '基本持平';
  return '用量偏低';
}

function verdictTone(s: SubscriptionUsageSummary): UiTone {
  if (!s.verdictAllowed || s.valueRatio === null) return 'neutral';
  if (s.valueRatio >= 1) return 'positive';
  if (s.valueRatio >= 0.4) return 'neutral';
  return 'warning';
}

function weeklyUsageLabel(row: WeeklyUsageRow): string {
  if (row.itemCount === 0) return '暂无观测记录';
  const cost = row.knownCostMicroUsd === null ? '未计价' : formatMicroUsd(row.knownCostMicroUsd);
  const partial = row.knownCostMicroUsd !== null && row.unpricedCount > 0 ? ' · 部分' : '';
  return `${formatTokenCount(row.tokens)} tokens · ${cost}${partial}`;
}

function quotaWindowLabel(window: QuotaWindowKind): string {
  return window === 'monthly' ? '本月' : '本周';
}

function quotaUnknownText(a: QuotaAssessment, nowMs: number): string {
  const ago = fmtAgo(a.reading.observedAtUtc, nowMs);
  if (a.unknownReason === 'reset_since_reading') return `上次读到是 ${ago}，之后已重置，等新数据`;
  if (a.unknownReason === 'stale') return `读数来自 ${ago}，已过时，不显示旧数字`;
  return '读数不完整，暂不显示';
}

@Component
export struct Usage {
  @Prop palette: Palette = LIGHT;
  @Prop season: Season = 'winter';
  @Prop @Watch('rebuildQuotaTiles') view: UsageView;
  @Prop scenario: UsageScenarioId = 'normal';
  @Prop subscriptions: Subscription[] = [];
  @Prop displayZone: string = 'Asia/Shanghai';
  @Prop endpoint: string = '';
  @Prop hasClaims: boolean = false;
  @Prop @Watch('rebuildQuotaTiles') relayState: RelayConnectionState | null = null;
  @Prop @Watch('rebuildQuotaTiles') liveQuotas: RelayQuotaView[] = [];
  @Prop relayRefreshing: boolean = false;
  @Prop usageDays: RelayUsageDays = 7;
  @Prop usageWindow: RelayWeekly | null = null;
  @Prop usageWindowLoading: boolean = false;
  @Prop usageWindowError: string = '';
  @Prop quotaLayout: QuotaLayout = 'bars';
  @Prop quotaFiveHour: boolean = true;
  @Prop quotaWidgetPlaced: boolean = false;
  @State activeView: 'quota' | 'usage' = 'quota';
  @State showRestQuotas: boolean = false;
  @State showAllDailyUsage: boolean = false;
  @State quotaTileRows: QuotaTile[] = [];
  @State quotaTilePairs: QuotaTile[][] = [];
  @State endedQuotaTiles: QuotaTile[] = [];
  private quotaListScroller: ListScroller = new ListScroller();
  scenarioChanged: (key: UsageScenarioId) => void = () => {};
  claim: (account: string, subscriptionId: string) => void = () => {};
  resetClaims: () => void = () => {};
  settings: () => void = () => {};
  addKimiSubscription: () => void = () => {};
  syncRelay: () => void = () => {};
  selectUsageWindow: (days: RelayUsageDays | null) => void = () => {};
  setQuotaFiveHour: (on: boolean) => void = () => {};
  refreshQuotas: () => void = () => {};
  dismissQuota: (periodKey: string) => void = () => {};
  toQuotaWidget: () => void = () => {};

  private liveDate(utc: string): string {
    return fmtInstantShort(new Date(relayUtcMs(utc)).toISOString(), this.displayZone);
  }

  private liveNotice(): string {
    const state = this.relayState;
    if (!state) return '';
    const cached = state.weeklyCache ? ' · 当前显示上次同步的缓存' : '';
    const error = relaySyncErrorMessage(state);
    if (error) return error + cached;
    if (state.state === 'verifying') return '正在验证 Relay 连接';
    const sourceNotice = relaySourceNotice(state, this.displayZone);
    if (sourceNotice) return sourceNotice;
    if (state.lastSyncAtMs !== undefined && this.view.nowMs - state.lastSyncAtMs >= 600_000) return 'Relay 缓存待更新';
    return '';
  }

  private usageSnapshots(): RelayWeekly[] {
    const snapshot = this.usageWindow ?? this.relayState?.weeklyCache;
    return snapshot ? [snapshot] : [];
  }

  @Builder
  liveUsageDetails() {
    Column({ space: Spacing.sectionGap }) {
      Column({ space: 4 }) {
        SegmentedBar({
          selected: String(this.usageDays),
          options: LIVE_WINDOW_OPTIONS,
          compact: true,
          palette: this.palette,
          onSelect: (value: string) => {
            this.showAllDailyUsage = false;
            this.selectUsageWindow(value === '1' ? 1 : value === '30' ? 30 : 7);
          }
        })
        Row({ space: 6 }) {
          if (this.usageWindowLoading) {
            LoadingProgress().width(13).height(13).color(this.palette.textMuted)
          }
          Text(this.usageWindowLoading ? '正在读取所选时段…' : this.usageWindowError)
            .fontSize(caption.size).fontColor(this.usageWindowLoading ? this.palette.textMuted : this.palette.statusWarning)
        }.width('100%').height(20).padding({ left: 4 })
      }
      .width('100%')

      if (this.usageWindow || this.relayState?.weeklyCache) {
        ForEach(this.usageSnapshots(), (snapshot: RelayWeekly) => {
          this.liveWindowCards(snapshot)
        }, (snapshot: RelayWeekly) => `${snapshot.from}:${snapshot.to}:${snapshot.totals.total_tokens}`)
      } else {
        NoticeBox({ message: this.usageWindowLoading ? '正在读取用量' : '暂无 Relay 用量快照',
          tone: 'info', palette: this.palette })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  liveWindowCards(window: RelayWeekly) {
    this.liveHeadline(window)
    if (window.daily && window.daily.length > 1) {
      this.liveDailyUsage(window.daily, maxDailyTokens(window.daily))
    }
    this.liveProviders(aggregateRelayByProvider(window.by_provider_model), window.totals.total_tokens)
    this.liveSourceCoverage(primaryRelaySource(window.sources), window.sources.length, window)
  }

  @Builder
  liveHeadline(window: RelayWeekly) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(window.days === 1 ? '今日已观测用量' : `近 ${window.days} 天已观测用量`)
          .fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary).layoutWeight(1)
        Text('API 等价价').fontSize(micro.size).fontColor(this.palette.textMuted)
      }.width('100%')

      Row({ space: 8 }) {
        if (window.sources.length === 0) {
          Text('暂无已同步来源').fontSize(body.size).fontColor(this.palette.textMuted)
        } else if (formatLiveCostCompact(window.totals) === '未计价') {
          Text(`${formatTokenCount(BigInt(window.totals.total_tokens))} tokens`)
            .fontSize(display.size).fontWeight(FontWeight.Bold).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
          Text('未计价').fontSize(caption.size).fontColor(this.palette.textMuted)
        } else {
          Text(formatLiveCostCompact(window.totals)).fontSize(display.size).fontWeight(FontWeight.Bold)
            .letterSpacing(display.letterSpacing).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(`${formatTokenCount(BigInt(window.totals.total_tokens))} tokens`)
            .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        }
      }.alignItems(VerticalAlign.Bottom).padding({ bottom: 2 })

      Text(`${this.liveDate(window.from)} 至 ${this.liveDate(window.to)}`)
        .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
      if (window.totals.unpriced_count !== '0' && window.totals.known_cost_micro_usd !== null) {
        Text('含未计价来源，未计入估值').fontSize(caption.size).fontColor(this.palette.statusWarning)
      }
      if (window.totals.event_count !== '0') {
        Row() {
          Text('已计价记录').fontSize(micro.size).fontColor(this.palette.textSecondary).layoutWeight(1)
          Text(`${Math.round(liveCountRatio(window.totals.known_cost_count, window.totals.event_count) * 100)}%`)
            .fontSize(micro.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
        }.width('100%').padding({ top: 3 })
        ProgressTrack({ ratio: liveCountRatio(window.totals.known_cost_count, window.totals.event_count), palette: this.palette })
      }
      if (window.possible_duplicate) {
        StatusBadge({ label: '跨来源可能重复计数', tone: 'warning', palette: this.palette })
      }
    }
    .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
    .shadow(cardShadow(this.palette))
  }

  @Builder
  liveDailyUsage(daily: RelayDailyUsage[], maxTokens: string) {
    Column({ space: 8 }) {
      Row() {
        Text('每日用量').fontSize(cardTitle.size).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.textPrimary).layoutWeight(1)
        Text('按已观测 tokens').fontSize(micro.size).fontColor(this.palette.textMuted)
      }.width('100%').padding({ left: 4, right: 4 })

      Column() {
        ForEach(daily.slice(this.showAllDailyUsage ? 0 : -7).reverse(), (day: RelayDailyUsage, i: number) => {
          if (i > 0) line(this.palette, Spacing.cardPad)
          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Text(liveDayLabel(day.date)).fontSize(caption.size).fontColor(this.palette.textPrimary).layoutWeight(1)
              Text(`${formatTokenCount(BigInt(day.totals.total_tokens))} · ${formatLiveCostCompact(day.totals)}` +
                (day.totals.unpriced_count !== '0' && day.totals.known_cost_micro_usd !== null ? ' · 含未计价' : ''))
                .fontSize(caption.size)
                .fontColor(formatLiveCostCompact(day.totals) === '未计价' ? this.palette.statusWarning : this.palette.textSecondary)
                .fontFeature('tnum 1')
            }.width('100%')
            ProgressTrack({ ratio: liveCountRatio(day.totals.total_tokens, maxTokens), palette: this.palette })
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 9, bottom: 9 })
        }, (day: RelayDailyUsage) => `${day.date}:${day.totals.total_tokens}:${day.totals.known_cost_micro_usd}:${day.totals.unpriced_count}:${maxTokens}`)
        if (daily.length > 7) {
          line(this.palette, Spacing.cardPad)
          Button(this.showAllDailyUsage ? '收起至最近 7 天' : `查看全部 ${daily.length} 天`, { type: ButtonType.Normal })
            .width('100%').height(42).fontSize(caption.size).fontColor(this.palette.textSecondary)
            .backgroundColor(this.palette.bgSurface)
            .onClick(() => { this.showAllDailyUsage = !this.showAllDailyUsage; })
        }
      }
      .width('100%').backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg }).clip(true)
    }.width('100%')
  }

  @Builder
  liveProviders(rows: RelayProviderUsage[], totalTokens: string) {
    Column({ space: 8 }) {
      Row() {
        Text('按工具分布').fontSize(cardTitle.size).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.textPrimary).layoutWeight(1)
        Text(`${rows.length} 个工具`).fontSize(micro.size).fontColor(this.palette.textMuted)
      }.width('100%').padding({ left: 4, right: 4 })

      Column() {
        if (rows.length === 0) {
          Text('此时段暂无已观测用量').fontSize(caption.size).fontColor(this.palette.textMuted).padding(20)
        }
        ForEach(rows, (row: RelayProviderUsage, i: number) => {
          if (i > 0) line(this.palette, Spacing.cardPad)
          Row({ space: 12 }) {
            SubscriptionIcon({ name: row.provider, category: 'coding', tileSize: 34, palette: this.palette })
            Column({ space: 6 }) {
              Row({ space: 8 }) {
                Text(row.provider).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                Text(formatLiveCostCompact(row.totals)).fontSize(body.size).fontWeight(FontWeight.Medium)
                  .fontColor(formatLiveCostCompact(row.totals) === '未计价' ? this.palette.statusWarning : this.palette.textPrimary)
                  .fontFeature('tnum 1')
              }.width('100%')
              ProgressTrack({
                ratio: liveCountRatio(row.totals.total_tokens, rows[0].totals.total_tokens),
                trackHeight: 5,
                palette: this.palette
              })
              Text(`${formatTokenCount(BigInt(row.totals.total_tokens))} tokens · 占 ${(liveCountRatio(row.totals.total_tokens, totalTokens) * 100).toFixed(1)}%` +
                (row.totals.unpriced_count !== '0' && row.totals.known_cost_micro_usd !== null ? ' · 含未计价' : ''))
                .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
        }, (row: RelayProviderUsage, i: number) => `${i}:${row.provider}:${row.totals.total_tokens}:${row.totals.known_cost_micro_usd}:${row.totals.unpriced_count}:${rows[0].totals.total_tokens}:${totalTokens}`)
      }
      .width('100%').backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
    }
    .width('100%')
  }

  private covTone(): 'positive' | 'warning' | 'danger' {
    if (this.view.summary.coverage >= 0.9) return 'positive';
    if (this.view.summary.coverage >= 0.7) return 'warning';
    return 'danger';
  }

  private assignedShare(): number {
    const s = this.view.summary;
    return s.observedCostMicroUsd > 0 ? (s.observedCostMicroUsd - s.unassignedCostMicroUsd) / s.observedCostMicroUsd : 0;
  }

  private assignedShareLabel(): string {
    if (this.view.summary.observedCostMicroUsd <= 0) return '—';
    return `${Math.round(this.assignedShare() * 100)}%`;
  }

  private attributedMicro(): number {
    return this.view.summary.observedCostMicroUsd - this.view.summary.unassignedCostMicroUsd;
  }

  private subsWithUsage(): SubscriptionUsageSummary[] {
    return this.view.summary.perSubscription.filter((s) => s.itemCount > 0);
  }

  private periodFeeTotal(): number {
    return this.subsWithUsage().reduce((acc, s) => acc + (s.periodFeeMicroUsd ?? 0), 0);
  }

  private feeMissingCount(): number {
    return this.subsWithUsage().filter((s) => s.periodFeeMicroUsd === null).length;
  }

  private findSub(id: string): Subscription | undefined {
    return this.subscriptions.find((s) => s.id === id);
  }

  private activeClaimTargets(): Subscription[] {
    return this.subscriptions.filter((s) => !s.deletedAtUtc && s.status === 'active');
  }

  private claimTargetOptions(targets: Subscription[]): SelectOption[] {
    const nameCounts = new Map<string, number>();
    for (const s of targets) {
      nameCounts.set(s.name, (nameCounts.get(s.name) ?? 0) + 1);
    }
    return targets.map((sub): SelectOption => {
      const dup = (nameCounts.get(sub.name) ?? 0) > 1;
      return { value: dup ? `${sub.name} (${sub.nextRenewalLocalDate})` : sub.name };
    });
  }

  @Builder
  coverageCard(label: string, lastSync: string, status: string, tone: UiTone, warnings: string, count: number,
    coverage: number) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text('来源覆盖').fontSize(cardTitle.size).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.textPrimary).layoutWeight(1)
        if (count > 1) {
          Text('另有 ' + (count - 1) + ' 个来源').fontSize(micro.size).fontColor(this.palette.textMuted)
        }
      }.width('100%')
      if (count === 0) {
        Text('暂无已同步设备').fontSize(caption.size).fontColor(this.palette.textMuted)
      } else {
        Row({ space: 10 }) {
          IconTile({ symbol: this.sourceIcon(label), tone: tone, tileSize: 32, palette: this.palette })
          Column({ space: 3 }) {
            Text(label).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(lastSync).fontSize(caption.size).fontColor(this.palette.textSecondary)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          StatusBadge({ label: status, tone: tone, palette: this.palette })
        }.width('100%')
        if (coverage >= 0) {
          Row() {
            Text('覆盖时段').fontSize(micro.size).fontColor(this.palette.textSecondary).layoutWeight(1)
            Text(`${Math.round(coverage * 100)}%`).fontSize(micro.size).fontColor(this.palette.textSecondary)
              .fontFeature('tnum 1')
          }.width('100%').padding({ top: 3 })
          ProgressTrack({ ratio: coverage, tone: coverage < 0.9 ? 'warning' : 'neutral', palette: this.palette })
        }
        if (warnings) {
          Text(warnings).fontSize(caption.size).fontColor(this.palette.statusWarning)
        }
      }
    }
    .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
  }

  private liveSourceWarnings(source: RelaySource): string {
    const warnings = source.coverage_flags
      .filter((flag) => flag !== source.coverage_status && flag !== 'observed_usage' && flag !== 'observed_zero')
      .map((flag) => relayCoverageLabel(flag));
    if (source.sync_issue && !source.coverage_flags.includes('sync_stalled')) warnings.push('最近一次同步有异常');
    return warnings.join(' · ');
  }

  @Builder
  liveSourceCoverage(source: RelaySource | undefined, count: number, window: RelayWeekly) {
    if (source) {
      this.coverageCard(source.device_label, source.last_success_at_utc
        ? '上次同步 ' + this.liveDate(source.last_success_at_utc) : '尚无成功同步',
        relayCoverageLabel(source.coverage_status),
        source.coverage_status === 'observed_usage' || source.coverage_status === 'observed_zero' ? 'info' : 'warning',
        this.liveSourceWarnings(source), count, liveCoverageRatio(source, window))
    } else {
      this.coverageCard('', '', '', 'neutral', '', 0, -1)
    }
  }

  private primaryDemoSource(): SourceCoverage | undefined {
    const sources = this.view.example.sources.slice().sort((a, b) =>
      Date.parse(b.lastSuccessAtUtc) - Date.parse(a.lastSuccessAtUtc));
    return sources.find((source) => source.status !== 'known_gap') ?? sources[0];
  }

  private demoSourceWarnings(): string {
    const warnings = this.view.example.sources.filter((source) => source.status !== 'healthy' && source.status !== 'observed_zero')
      .map((source) => source.statusDetail);
    return warnings.join(' · ');
  }

  @Builder
  demoSourceCoverage(source: SourceCoverage | undefined) {
    if (source) {
      this.coverageCard(source.deviceLabel,
        source.status === 'known_gap' ? '尚无成功同步' : '上次同步 ' + fmtInstantShort(source.lastSuccessAtUtc, this.displayZone),
        coverageLabel(source.status), coverageTone(source.status),
        this.demoSourceWarnings(),
        this.view.example.sources.length, -1)
    } else {
      this.coverageCard('', '', '', 'neutral', '', 0, -1)
    }
  }

  private sourceIcon(label: string): Resource {
    if (label.includes('网页')) return $r('sys.symbol.worldclock');
    if (label.includes('iPad') || label.includes('平板')) return $r('sys.symbol.pad');
    return $r('sys.symbol.pc');
  }

  aboutToAppear(): void {
    this.rebuildQuotaTiles();
  }

  /** Demo readings per subscription, or Relay quota pools, as one list of tiles. */
  private rebuildQuotaTiles(): void {
    if (this.relayState) {
      this.setQuotaTiles(this.liveQuotas.map((row: RelayQuotaView): QuotaTile => {
        const q = row.quota;
        return {
          key: row.periodKey, periodKey: row.periodKey, ended: row.ended, name: q.name,
          windowLabel: q.window === 'monthly' ? '本月' : '本周',
          fraction: q.remainingFraction, state: q.state, resetAtUtc: q.resetAtUtc, runsOutAtUtc: q.runsOutAtUtc,
          unknownText: row.ended ? '额度周期已结束' : '读数过时或不可用'
        };
      }));
      return;
    }
    this.setQuotaTiles(this.view.quotaRows.map((row: QuotaRowItem): QuotaTile => ({
      key: row.subscription.id, periodKey: row.periodKey,
      ended: row.lead.unknownReason === 'reset_since_reading',
      name: row.subscription.name, windowLabel: quotaWindowLabel(row.lead.reading.window),
      fraction: row.lead.remainingFraction, state: row.lead.state, resetAtUtc: row.lead.resetAtUtc,
      runsOutAtUtc: row.lead.runsOutAtUtc, fiveHour: row.fiveHour, unknownText: quotaUnknownText(row.lead, this.view.nowMs)
    })));
  }

  private tileColor(t: QuotaTile): string {
    if (t.state === 'exhausted') return this.palette.statusDanger;
    if (t.state === 'runs_out') return this.palette.statusWarning;
    return this.palette.textPrimary;
  }

  private tileTone(t: QuotaTile): 'neutral' | 'warning' | 'danger' {
    if (t.state === 'exhausted') return 'danger';
    if (t.state === 'runs_out') return 'warning';
    return 'neutral';
  }

  private tilePaceColor(t: QuotaTile): string {
    if (t.state === 'exhausted') return this.palette.statusDanger;
    if (t.state === 'runs_out') return this.palette.statusWarning;
    return this.palette.statusPositive;
  }

  /** `照现在速度周五用完` — the day only; the hour of a projection is false precision. */
  private tilePace(t: QuotaTile, short: boolean): string {
    if (t.state === 'exhausted') return '已用完';
    if (t.state === 'runs_out' && t.runsOutAtUtc) {
      const etaMs = Date.parse(t.runsOutAtUtc);
      if (Number.isFinite(etaMs) && etaMs <= this.view.nowMs) return '按上次速度可能已用完';
      return `${short ? '预计' : '照现在速度'}${fmtSoon(t.runsOutAtUtc, this.displayZone, this.view.nowMs, false)}用完`;
    }
    return '够用';
  }

  private quotaLatestText(): string {
    const latest = this.relayState
      ? (this.relayState.lastSyncAtMs !== undefined ? new Date(this.relayState.lastSyncAtMs).toISOString() : '')
      : this.view.quotaLatestObservedUtc;
    const latestText = latest ? `最新读数：${fmtAgo(latest, this.view.nowMs)}` : '';
    if (this.relayRefreshing) return latestText ? `刷新中 · ${latestText}` : '刷新中…';
    if (this.relayState?.lastError && latest) return `刷新失败 · ${latestText}`;
    return latestText;
  }

  @Builder
  fiveHourLine(a: QuotaAssessment, compact: boolean) {
    Column({ space: 3 }) {
      ProgressTrack({ ratio: a.remainingFraction ?? 0, trackHeight: 3, palette: this.palette,
        tone: a.state === 'exhausted' ? 'danger' : a.state === 'runs_out' ? 'warning' : 'neutral' })
      Text(`5 小时 · ${a.remainingFraction === null ? '未知' : '剩 ' + Math.round(a.remainingFraction * 100) + '%'}`)
        .fontSize(micro.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
      if (a.remainingFraction !== null) {
        Text((a.state === 'exhausted' ? '已用完 · ' : a.state === 'runs_out' ? '很快用完 · ' : '') +
          fmtSoon(a.resetAtUtc, this.displayZone, this.view.nowMs, !compact) + ' 重置')
          .fontSize(micro.size).fontColor(a.state === 'exhausted' ? this.palette.statusDanger :
            a.state === 'runs_out' ? this.palette.statusWarning : this.palette.textMuted)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }.width('100%').alignItems(HorizontalAlign.Start).margin({ top: 10 })
  }

  @Builder
  quotaBarRow(t: QuotaTile) {
    Column({ space: 0 }) {
      Row({ space: 12 }) {
        Text(t.name)
          .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (t.fraction === null) {
          Text('未知').fontSize(body.size).fontColor(this.palette.textMuted)
        } else {
          Text(`${Math.round(t.fraction * 100)}%`)
            .fontSize(20).lineHeight(28).fontWeight(FontWeight.Medium)
            .fontColor(this.tileColor(t)).fontFeature('tnum 1')
        }
      }.width('100%').alignItems(VerticalAlign.Bottom)

      if (t.fraction === null) {
        Text(t.unknownText).fontSize(caption.size).fontColor(this.palette.textMuted).margin({ top: 4 })
      } else {
        Column() {
          ProgressTrack({ ratio: t.fraction, tone: this.tileTone(t), palette: this.palette })
        }.width('100%').margin({ top: 8 })

        Row({ space: 12 }) {
          Text(`${t.windowLabel}剩余 · ${fmtSoon(t.resetAtUtc, this.displayZone, this.view.nowMs)} 重置`)
            .fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          Text(this.tilePace(t, false))
            .fontSize(caption.size)
            .fontWeight(t.state === 'exhausted' ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(this.tilePaceColor(t)).fontFeature('tnum 1').maxLines(1)
        }.width('100%').margin({ top: 6 }).alignItems(VerticalAlign.Center)
      }
      if (t.fiveHour && (this.quotaFiveHour || t.fiveHour.state === 'exhausted')) {
        this.fiveHourLine(t.fiveHour, false)
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start)
    .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 14, bottom: 14 })
    .id('quota-bar-' + t.key)
  }

  /** The card layout: one ring per plan, like the home-screen quota widget. */
  @Builder
  quotaCard(t: QuotaTile) {
    Column({ space: 0 }) {
      Text(t.name).fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Row({ space: 12 }) {
        RingMeter({
          value: t.fraction, diameter: 56, stroke: 5, palette: this.palette,
          arc: t.state === 'ok' ? this.palette.accentPrimary : this.tileColor(t),
          label: `${t.name} ${t.windowLabel}剩余 ${t.fraction === null ? '未知' : Math.round(t.fraction * 100) + '%'}`,
          centerText: t.fraction === null ? '—' : `${Math.round(t.fraction * 100)}%`,
          centerColor: t.fraction === null ? this.palette.textMuted : this.tileColor(t),
          centerSize: 15,
          centerWeight: FontWeight.Medium
        })
        Column({ space: 2 }) {
          Text(`${t.windowLabel}剩余`).fontSize(micro.size).fontColor(this.palette.textSecondary)
          if (t.fraction === null) {
            Text('未知').fontSize(caption.size).fontColor(this.palette.textMuted)
          } else {
            Text(this.tilePace(t, true)).fontSize(caption.size)
              .fontWeight(t.state === 'exhausted' ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.tilePaceColor(t)).fontFeature('tnum 1')
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').margin({ top: 10 }).alignItems(VerticalAlign.Center)
      Text(t.fraction === null ? t.unknownText : `${fmtSoon(t.resetAtUtc, this.displayZone, this.view.nowMs)} 重置`)
        .fontSize(micro.size).lineHeight(14).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).margin({ top: 10 })
      if (t.fiveHour && (this.quotaFiveHour || t.fiveHour.state === 'exhausted')) {
        this.fiveHourLine(t.fiveHour, true)
      }
    }
    .layoutWeight(1).alignItems(HorizontalAlign.Start).padding(14)
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
    .shadow(cardShadow(this.palette))
  }

  @Builder
  quotaRestList(hasTiles: boolean) {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(hasTiles
          ? `另有 ${this.view.quotaRestNames.length} 个订阅暂无额度数据`
          : `${this.view.quotaRestNames.length} 个订阅暂无额度数据`)
          .fontSize(caption.size).fontColor(this.palette.textMuted).layoutWeight(1)
        SymbolGlyph(this.showRestQuotas ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
          .fontSize(13).fontColor([this.palette.textMuted])
      }
      .width('100%')
      .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
      .onClick(() => { this.showRestQuotas = !this.showRestQuotas; })

      if (this.showRestQuotas) {
        Text(this.view.quotaRestNames.join('、'))
          .fontSize(caption.size).lineHeight(18).fontColor(this.palette.textSecondary)
          .padding({ left: Spacing.cardPad, right: Spacing.cardPad, bottom: 12 })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  private quotaEmptyText(): string {
    if (this.relayState) {
      if (this.relayRefreshing) return '正在获取额度…';
      if (this.relayState.lastError) return '没能获取额度，稍后会自动再试，也可以点右上角刷新。';
      return '暂无周额度读数。';
    }
    return '还没有任何订阅的额度数据。';
  }

  private hasRestList(): boolean {
    return !this.relayState && this.view.quotaRestNames.length > 0;
  }

  @Builder
  quotaDelete(t: QuotaTile) {
    Button('删除', { type: ButtonType.Normal })
      .width(76).height('100%').fontSize(caption.size).fontColor(Color.White)
      .backgroundColor(this.palette.statusDanger)
      .accessibilityText('删除已结束额度 ' + t.name)
      .onClick(() => {
        this.quotaListScroller.closeAllSwipeActions();
        this.dismissQuota(t.periodKey);
      })
  }

  @Builder
  quotaListItem(t: QuotaTile) {
    if (t.ended) {
      ListItem() {
        if (this.quotaLayout === 'cards') {
          Row() { this.quotaCard(t) }.width('100%')
        } else {
          this.quotaBarRow(t)
        }
      }
      .swipeAction({ end: () => { this.quotaDelete(t); }, edgeEffect: SwipeEdgeEffect.Spring })
    } else {
      ListItem() { this.quotaBarRow(t) }
    }
  }

  @Builder
  quotaSection() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.relayState ? '近 7 天套餐额度' : '各订阅套餐')
          .fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        Text(this.quotaLatestText())
          .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        Stack({ alignContent: Alignment.Center }) {
          if (this.relayRefreshing) {
            LoadingProgress().width(17).height(17).color(this.palette.textSecondary)
          } else {
            SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(15).fontColor([this.palette.textSecondary])
          }
        }
        .width(32).height(32).borderRadius(Radius.full)
        .opacity(this.relayRefreshing ? 0.6 : 1)
        .enabled(!this.relayRefreshing)
        .onClick(() => this.refreshQuotas())
      }.width('100%').padding({ left: 4 }).alignItems(VerticalAlign.Center)

      if (this.quotaTileRows.some((tile) => tile.fiveHour !== undefined)) {
        Row({ space: 8 }) {
          Text('5 小时窗口').fontSize(caption.size).fontColor(this.palette.textSecondary).layoutWeight(1)
          Toggle({ type: ToggleType.Switch, isOn: this.quotaFiveHour })
            .selectedColor(this.palette.accentPrimary)
            .accessibilityText('5 小时窗口')
            .onChange((enabled: boolean) => this.setQuotaFiveHour(enabled))
        }.width('100%').padding({ left: 4, right: 4 })
      }

      if (this.quotaTileRows.length === 0) {
        // One empty state: the reason, with the plans it covers folded in.
        Column({ space: 0 }) {
          Text(this.quotaEmptyText()).fontSize(caption.size).fontColor(this.palette.textMuted)
            .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 16, bottom: this.hasRestList() ? 4 : 16 })
          if (!this.relayState && this.subscriptions.filter((s) => s.status === 'active').length === 0) {
            Text('在「订阅」页添加活跃订阅后，将显示对应套餐的周/月剩余额度。')
              .fontSize(micro.size).fontColor(this.palette.textMuted)
              .padding({ left: Spacing.cardPad, right: Spacing.cardPad, bottom: 16 })
          }
          if (this.hasRestList()) {
            this.quotaRestList(false)
          }
        }
        .width('100%').alignItems(HorizontalAlign.Start)
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      } else {
        List({ scroller: this.quotaListScroller, space: this.quotaLayout === 'cards' ? 10 : 0 }) {
          if (this.quotaLayout === 'cards') {
            ForEach(this.quotaTilePairs, (pair: QuotaTile[]) => {
              ListItem() {
                Row({ space: 10 }) {
                  this.quotaCard(pair[0])
                  if (pair.length > 1) {
                    this.quotaCard(pair[1])
                  } else {
                    Column().layoutWeight(1)
                  }
                }.width('100%').alignItems(VerticalAlign.Top)
              }
            }, (pair: QuotaTile[]) => pair.map((t) => this.tileKey(t)).join('|'))
            ForEach(this.endedQuotaTiles, (t: QuotaTile) => {
              this.quotaListItem(t)
            }, (t: QuotaTile) => this.tileKey(t))
          } else {
            ForEach(this.quotaTileRows, (t: QuotaTile) => {
              this.quotaListItem(t)
            }, (t: QuotaTile) => this.tileKey(t))
          }
        }
        .width('100%')
        .scrollBar(BarState.Off)
        .nestedScroll({ scrollForward: NestedScrollMode.PARENT_FIRST, scrollBackward: NestedScrollMode.PARENT_FIRST })
        .backgroundColor(this.quotaLayout === 'bars' ? this.palette.bgSurface : Color.Transparent)
        .border({ width: this.quotaLayout === 'bars' ? 1 : 0, color: this.palette.borderDefault, radius: Radius.lg })
        .divider(this.quotaLayout === 'bars'
          ? { strokeWidth: 1, color: this.palette.borderDefault, startMargin: Spacing.cardPad, endMargin: Spacing.cardPad }
          : null)
        .clip(this.quotaLayout === 'bars')
        if (this.hasRestList()) {
          Column() {
            this.quotaRestList(true)
          }
          .width('100%').margin({ top: 2 })
          .backgroundColor(this.palette.bgSurface)
          .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
          .clip(true)
          .shadow(cardShadow(this.palette))
        }
      }

      if (this.quotaTileRows.length > 0) {
        Text('「够用」按本周期至今的平均速度推算。读数过时或周期已重置时显示「未知」，不沿用旧数字。')
          .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted)
          .padding({ left: 4, right: 4 })
        Row({ space: 8 }) {
          Text(this.quotaWidgetPlaced ? '桌面小组件里已有「额度」' : '额度也可以放进桌面小组件')
            .fontSize(micro.size).fontColor(this.palette.textMuted).layoutWeight(1)
          Row({ space: 4 }) {
            SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(13).fontColor([this.palette.textSecondary])
            Text(this.quotaWidgetPlaced ? '查看小组件' : '添加额度小组件')
              .fontSize(caption.size).fontColor(this.palette.textSecondary)
          }
          .padding({ left: 8, top: 6, bottom: 6 })
          .onClick(() => this.toQuotaWidget())
        }.width('100%').padding({ left: 4, right: 4 }).alignItems(VerticalAlign.Center)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  private tileKey(t: QuotaTile): string {
    return `${t.key}:${t.ended}:${t.state}:${t.fraction ?? 'u'}:${t.resetAtUtc}:${t.runsOutAtUtc ?? ''}:${t.unknownText}:${t.fiveHour?.remainingFraction}:${t.fiveHour?.resetAtUtc}:${t.fiveHour?.state}`;
  }

  private setQuotaTiles(tiles: QuotaTile[]): void {
    const pairs: QuotaTile[][] = [];
    const current = tiles.filter((tile) => !tile.ended);
    for (let i = 0; i < current.length; i += 2) pairs.push(current.slice(i, i + 2));
    this.endedQuotaTiles = tiles.filter((tile) => tile.ended);
    this.quotaTileRows = tiles;
    this.quotaTilePairs = pairs;
  }

  @Builder
  usageDetailsSection() {
    Column({ space: Spacing.sectionGap }) {
      // 1. Headline Valuation Card (1:1 Claude)
      Column({ space: 0 }) {
        Column({ space: 10 }) {
          Row() {
            Text(`近 ${this.view.summary.windowDays} 天已观测用量估值`)
              .fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary).layoutWeight(1)
            Text('API 等价价').fontSize(micro.size).fontColor(this.palette.textMuted)
          }.width('100%')

          Row({ space: 8 }) {
            AmountText({
              minor: Math.round(this.view.summary.observedCostMicroUsd / 10000),
              currency: 'USD',
              amountSize: 'display',
              palette: this.palette
            })
            Text(`${formatTokenCount(this.view.summary.totalTokens)} tokens`)
              .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1').margin({ bottom: 4 })
          }.alignItems(VerticalAlign.Bottom)

          if (this.view.summary.unpricedItemCount > 0) {
            Text(`另有 ${this.view.summary.unpricedItemCount} 条未计价，未计入估值`)
              .fontSize(caption.size).fontColor(this.palette.statusWarning)
          }

          Column({ space: 8 }) {
            Row({ space: 10 }) {
              Text('数据覆盖').fontSize(caption.size).fontColor(this.palette.textSecondary).width(54)
              Column() {
                ProgressTrack({ ratio: this.view.summary.coverage, tone: this.covTone(), palette: this.palette })
              }.layoutWeight(1)
              Text(`${Math.round(this.view.summary.coverage * 100)}%`)
                .fontSize(caption.size).fontWeight(FontWeight.Medium)
                .fontColor(this.covTone() === 'positive' ? this.palette.statusPositive
                  : this.covTone() === 'warning' ? this.palette.statusWarning : this.palette.statusDanger)
                .fontFeature('tnum 1').width(38).textAlign(TextAlign.End)
            }.width('100%').alignItems(VerticalAlign.Center)

            Row({ space: 10 }) {
              Text('已归属').fontSize(caption.size).fontColor(this.palette.textSecondary).width(54)
              Column() {
                ProgressTrack({ ratio: this.assignedShare(), tone: 'neutral', palette: this.palette })
              }.layoutWeight(1)
              Text(this.assignedShareLabel())
                .fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                .fontFeature('tnum 1').width(38).textAlign(TextAlign.End)
            }.width('100%').alignItems(VerticalAlign.Center)
          }.width('100%').margin({ top: 4 })

          if (this.view.summary.coverage < 0.9) {
            NoticeBox({
              message: '覆盖不足：缺失时段的用量是「未知」，不是 0。此时不提供留/退建议。',
              tone: 'danger',
              palette: this.palette
            })
          }
        }.width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)

        line(this.palette)
        Row({ space: 0 }) {
          Column({ space: 2 }) {
            Text('已归属估值').fontSize(micro.size).fontColor(this.palette.textMuted)
            AmountText({
              minor: Math.round(this.attributedMicro() / 10000),
              currency: 'USD',
              amountSize: 'title',
              palette: this.palette
            })
          }.layoutWeight(1).padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            .alignItems(HorizontalAlign.Start)

          Divider().vertical(true).height(58).color(this.palette.borderDefault).strokeWidth(0.8)

          Column({ space: 2 }) {
            Text('同期订阅费（约）').fontSize(micro.size).fontColor(this.palette.textMuted)
            AmountText({
              minor: Math.round(this.periodFeeTotal() / 10000),
              currency: 'USD',
              amountSize: 'title',
              muted: true,
              palette: this.palette
            })
            if (this.feeMissingCount() > 0) {
              Text(`不含 ${this.feeMissingCount()} 项缺汇率`).fontSize(micro.size).fontColor(this.palette.statusWarning)
            }
          }.layoutWeight(1).padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            .alignItems(HorizontalAlign.Start)
        }.width('100%')
      }
      .width('100%')
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .clip(true)
      .shadow(cardShadow(this.palette))

      // 2. Weekly CLI Usage + Codex Weekly Quota Card (Weekly-only, NO 5h window)
      Column({ space: 8 }) {
        Row() {
          Text('近 7 天周用量').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).layoutWeight(1)
          Text(`覆盖 ${Math.round(this.view.weeklyCoverage * 100)}%`)
            .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        }.width('100%').padding({ left: 4, right: 4 })

        Column({ space: 10 }) {
          ForEach(this.view.weekly, (row: WeeklyUsageRow, idx: number) => {
            if (idx > 0) line(this.palette)
            Row({ space: 8 }) {
              Text(row.provider).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).layoutWeight(1)
              Text(weeklyUsageLabel(row)).fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
            }.width('100%').padding({ top: 2, bottom: 2 })
          }, (row: WeeklyUsageRow) => row.provider + weeklyUsageLabel(row))

          line(this.palette)

          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Text('Codex 周额度').fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).layoutWeight(1)
              StatusBadge({
                label: this.view.quotaStatus === 'fresh' ? '周快照有效' : (this.view.quotaStatus === 'reset' ? '已过重置' : '超过 48h 过期'),
                tone: this.view.quotaStatus === 'fresh' ? 'info' : 'warning',
                palette: this.palette
              })
              Text(this.view.quotaStatus === 'fresh' ? `${(this.view.example.codexWeeklyQuota.usedBps / 100).toFixed(1)}%` : '未知')
                .fontSize(body.size).fontWeight(FontWeight.Medium)
                .fontColor(this.view.quotaStatus === 'fresh' ? this.palette.textPrimary : this.palette.textMuted)
                .fontFeature('tnum 1')
            }.width('100%').alignItems(VerticalAlign.Center)

            if (this.view.quotaStatus === 'fresh') {
              ProgressTrack({
                ratio: this.view.example.codexWeeklyQuota.usedBps / 10000,
                tone: 'neutral',
                palette: this.palette
              })
            } else {
              Text('快照已过期或周期已重置，不沿用旧百分比，等待桌面端下次采样。')
                .fontSize(caption.size).fontColor(this.palette.textMuted)
            }

            Row() {
              Text(`采样 ${fmtInstantShort(this.view.example.codexWeeklyQuota.sourceAsOfUtc, this.displayZone)}`)
                .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
              Blank()
              Text(`重置 ${fmtInstantShort(this.view.example.codexWeeklyQuota.resetsAtUtc, this.displayZone)}`)
                .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }.width('100%')
          }.width('100%')
        }
        .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 3. Unassigned Claims
      if (this.view.claims.length > 0) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text('待认领用量').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
            Text(`${this.view.claims.length} 组`).fontSize(caption.size).fontColor(this.palette.textMuted)
          }.padding({ left: 4 })

          Column({ space: 0 }) {
            ForEach(this.view.claims, (item: ClaimOption, idx: number) => {
              if (idx > 0) line(this.palette, 60)
              Column({ space: 10 }) {
                Row({ space: 12 }) {
                  IconTile({ symbol: $r('sys.symbol.questionmark_circle'), tone: 'info', tileSize: 32, palette: this.palette })
                  Column({ space: 2 }) {
                    Text(item.provider).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                    Text(`${item.servedModel} · ${item.accountRef} · ${item.devices}`)
                      .fontSize(caption.size).fontColor(this.palette.textMuted)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                  AmountText({
                    minor: Math.round(item.costMicroUsd / 10000),
                    currency: 'USD',
                    amountSize: 'body',
                    palette: this.palette
                  })
                }.width('100%')

                Row({ space: 8 }) {
                  if (item.provider === 'Kimi Code' && !this.subscriptions.some((sub) =>
                    sub.name === 'Kimi Code' || sub.cancelActionUrl === 'https://www.kimi.com/code/console')) {
                    Button('＋ 添加 Kimi Code 订阅', { type: ButtonType.Normal })
                      .height(32).fontSize(caption.size).fontColor(this.palette.textPrimary)
                      .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
                      .onClick(() => this.addKimiSubscription())
                  }
                  if (this.activeClaimTargets().length > 0) {
                    Select(this.claimTargetOptions(this.activeClaimTargets()))
                      .value('认领到订阅')
                      .height(32).font({ size: caption.size })
                      .fontColor(this.palette.accentOnPrimary)
                      .backgroundColor(this.palette.accentPrimary)
                      .borderRadius(Radius.md)
                      .onSelect((i: number) => {
                        const targets = this.activeClaimTargets();
                        if (i >= 0 && i < targets.length) {
                          this.claim(item.accountRef, targets[i].id);
                        }
                      })
                  } else {
                    Text('先添加活跃订阅即可认领此组用量').fontSize(caption.size).fontColor(this.palette.textMuted)
                  }
                }.width('100%').justifyContent(FlexAlign.End)
              }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            }, (item: ClaimOption, idx: number) => `${idx}:${item.accountRef}:${item.servedModel}:${item.devices}:${item.costMicroUsd}:${item.items}`)
          }
          .width('100%')
          .backgroundColor(this.palette.bgSurface)
          .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
          .clip(true)
          .shadow(cardShadow(this.palette))
        }.width('100%').alignItems(HorizontalAlign.Start)
      }

      // 4. Per-Subscription Value Comparison
      Column({ space: 8 }) {
        Row() {
          Text('订阅对比').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).layoutWeight(1)
          Row({ space: 4 }) {
            Row().width(2).height(10).borderRadius(1).backgroundColor(this.palette.statusInfo)
            Text('订阅费').fontSize(micro.size).fontColor(this.palette.textMuted)
          }.alignItems(VerticalAlign.Center)
        }.width('100%').padding({ left: 4, right: 4 })

        Column({ space: 0 }) {
          if (this.subsWithUsage().length === 0) {
            Text('暂无已归属的用量').fontSize(caption.size).fontColor(this.palette.textMuted)
              .padding(24).width('100%').textAlign(TextAlign.Center)
          } else {
            ForEach(this.subsWithUsage(), (row: SubscriptionUsageSummary, idx: number) => {
              if (idx > 0) line(this.palette, 68)
              Row({ space: 12 }) {
                SubscriptionIcon({
                  name: row.name,
                  category: this.findSub(row.subscriptionId)?.category ?? 'other',
                  palette: this.palette
                })
                Column({ space: 6 }) {
                  Row({ space: 8 }) {
                    Text(row.name).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                    StatusBadge({ label: verdictText(row), tone: verdictTone(row), palette: this.palette })
                  }.width('100%')

                  ValueCompareBar({
                    observed: row.observedCostMicroUsd,
                    fee: row.periodFeeMicroUsd,
                    dim: !row.verdictAllowed,
                    palette: this.palette
                  })

                  Text(`${formatMicroUsd(row.observedCostMicroUsd)} / ≈${row.periodFeeMicroUsd === null ? '—' : formatMicroUsd(row.periodFeeMicroUsd)}` +
                    (row.valueRatio !== null ? ` · ${row.valueRatio.toFixed(1)}×` : '') +
                    (row.unpricedItemCount > 0 ? ` · ${row.unpricedItemCount} 条未计价` : ''))
                    .fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')

                  if (!row.verdictAllowed && row.verdictBlockers.length > 0) {
                    Text(row.verdictBlockers.join('；')).fontSize(micro.size).fontColor(this.palette.textMuted)
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }
              .width('100%').alignItems(VerticalAlign.Top)
              .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 14, bottom: 14 })
            }, (row: SubscriptionUsageSummary, idx: number) => `${idx}:${row.subscriptionId}:${row.name}:${row.itemCount}:${row.observedCostMicroUsd}:${row.periodFeeMicroUsd ?? 'n'}:${row.unpricedItemCount}:${row.verdictAllowed ? 1 : 0}:${row.verdictBlockers.join('|')}`)
          }
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      this.demoSourceCoverage(this.primaryDemoSource())

      // 6. Model Breakdown
      if (this.view.models.length > 0) {
        Column({ space: 8 }) {
          Text('模型明细').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).padding({ left: 4 })
          Column({ space: 0 }) {
            ForEach(this.view.models, (m: ModelRow, idx: number) => {
              if (idx > 0) line(this.palette, Spacing.cardPad)
              Column({ space: 5 }) {
                Row({ space: 8 }) {
                  Text(m.model).fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                  if (m.unpriced) {
                    Text('未计价').fontSize(caption.size).fontColor(this.palette.statusWarning)
                  } else {
                    AmountText({ minor: Math.round(m.cost / 10000), currency: 'USD', amountSize: 'body', palette: this.palette })
                  }
                }.width('100%')

                if (!m.unpriced) {
                  ProgressTrack({ ratio: m.cost / this.view.maxModelCost, tone: 'neutral', trackHeight: 3, palette: this.palette })
                }

                Text(`${m.provider} → ${m.subId ? (this.findSub(m.subId)?.name ?? '—') : '待认领'} · ${formatTokenCount(m.tokens)} tokens${m.upstream ? ' · 上游报价' : ''}`)
                  .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              .width('100%').alignItems(HorizontalAlign.Start)
              .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 11, bottom: 11 })
            }, (m: ModelRow) => `${m.key}:${m.subId}:${m.cost}:${m.unpriced ? 1 : 0}:${m.tokens.toString()}`)
          }
          .width('100%')
          .backgroundColor(this.palette.bgSurface)
          .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
          .clip(true)
          .shadow(cardShadow(this.palette))
        }.width('100%').alignItems(HorizontalAlign.Start)
      }

      // 7. Relay Entry
      Row({ space: 12 }) {
        IconTile({ symbol: $r('sys.symbol.externaldrive'), tone: 'neutral', tileSize: 34, palette: this.palette })
        Column({ space: 2 }) {
          Text('Relay 同步服务').fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          Text(this.endpoint ? this.endpoint : '配对后同步近 7 天用量与周额度')
            .fontSize(caption.size).fontColor(this.palette.textMuted).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text('配置').fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
      }
      .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette))
      .onClick(() => this.settings())
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: Spacing.sectionGap }) {
      // Claude PageHeader with reactive HeaderArt in 0-height layer
      Stack({ alignContent: Alignment.TopStart }) {
        Row() {
          HeaderArt({ page: 'usage', season: this.season, palette: this.palette })
        }
        .width('100%')
        .height(0)
        .justifyContent(FlexAlign.End)
        .alignItems(VerticalAlign.Top)
        .offset({ x: 16, y: -14 })
        .hitTestBehavior(HitTestMode.None)

        Row() {
          Column({ space: 2 }) {
            Row({ space: 6 }) {
              if (this.relayState) {
                Text('Relay 同步').fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted)
              } else {
                Text('V2 交互预演').fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted)
                MockTag({ palette: this.palette })
              }
            }.height(16).alignItems(VerticalAlign.Center)
            Text('用量')
              .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
              .fontColor(this.palette.textPrimary)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)

          if (this.relayState) {
            Button(this.relayRefreshing ? '正在同步…' : '立即同步', { type: ButtonType.Normal })
              .enabled(!this.relayRefreshing && this.relayState.state !== 'auth_required')
              .height(30).fontSize(caption.size).fontColor(this.palette.textSecondary)
              .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
              .padding({ left: 10, right: 10 }).onClick(() => this.syncRelay())
          } else if (this.activeView === 'usage' && this.hasClaims) {
            Button('重置认领', { type: ButtonType.Normal })
              .height(30).fontSize(caption.size).fontColor(this.palette.textSecondary)
              .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
              .padding({ left: 10, right: 10 })
              .onClick(() => this.resetClaims())
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Bottom)
        .padding({ left: 4, right: 4, top: 10, bottom: 4 })
      }
      .width('100%')

      // Primary View Switcher: 剩余额度 (default) | 用量
      SegmentedBar({
        selected: this.activeView,
        options: VIEW_OPTIONS,
        palette: this.palette,
        onSelect: (val: string) => {
          const next = val === 'usage' ? 'usage' : 'quota';
          if (next !== 'quota') this.showRestQuotas = false;
          this.activeView = next;
          this.selectUsageWindow(next === 'usage' ? this.usageDays : null);
        }
      })

      if (this.relayState) {
        if (this.liveNotice().length > 0) {
          NoticeBox({ message: this.liveNotice(), palette: this.palette, tone: this.relayState.lastError ? 'warning' : 'info',
            actionLabel: this.relayState.state === 'auth_required' ? '打开设置' : '', onAction: () => this.settings() })
        } else if (this.relayState.lastSyncAtMs !== undefined) {
          Text(`同步于 ${fmtAgo(new Date(this.relayState.lastSyncAtMs).toISOString(), this.view.nowMs)}`)
            .fontSize(caption.size).fontColor(this.palette.textMuted)
        }
      }
      if (this.activeView === 'quota') {
        this.quotaSection()
      } else if (this.relayState) {
        this.liveUsageDetails()
      } else {
        this.usageDetailsSection()
      }

      // Demo Scenarios at bottom (aligned with upstream UsageTab.tsx)
      if (!this.relayState) {
        Column({ space: 8 }) {
          Text('演示场景').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).padding({ left: 4 })
          SegmentedBar({
            selected: this.scenario,
            options: SCENARIO_OPTIONS,
            palette: this.palette,
            onSelect: (val: string) => this.scenarioChanged(val as UsageScenarioId)
          })
          Text(scenarioDesc(this.scenario)).fontSize(caption.size).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
