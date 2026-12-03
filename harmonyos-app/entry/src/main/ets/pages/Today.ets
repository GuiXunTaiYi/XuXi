import { STORE_OFFLINE } from '../core/edition';
import { QuotaLayout } from '../core/layouts';
import { RingMeter } from '../components/RingMeter';
import { Ledger } from '../data/Store';
import { isRestrictedDirectOpenUrl } from '../core/backup';
import { DecisionQueueEntry, buildDecisionQueue, foldedDecisionsLabel, todayDecisionGroup } from '../core/decisions';
import { UpcomingCharge, UpcomingProjection, projectUpcomingCharges } from '../core/projection';
import { ConversionResult, convertedAmount, convertTotals, formatMinor } from '../core/money';
import { SubscriptionIconRef, subscriptionIconFile } from '../core/customIcon';
import { DecisionState, MoneyAmount, ReminderSchedule, SubscriptionCategory, SubscriptionTerm, WidgetQuota } from '../core/types';
import { RelayConnectionState, relayStatusLabel } from '../core/relayParse';
import { termsAt } from '../core/terms';
import { addDays, diffDays, parseLocalDate, weekdayIndex } from '../core/localDate';
import { Season } from '../core/season';
import { customIconUri } from '../platform/CustomIconFiles';
import { UsageView, QuotaRowItem } from './Usage';
import { Palette, LIGHT, Radius, Spacing, body, caption, cardTitle, micro } from '../theme/Tokens';
import { HeaderArt } from '../components/HeaderArt';
import {
  AmountText, DateTile, DecisionControl, MockTag, NoticeBox, ProgressTrack,
  StatusBadge, SubscriptionIcon, SurfaceModifier, cardShadow, fmtCompactMoney,
  fmtDateShort, fmtDateWeek, fmtRelativeDays, fmtSoon, line, reminderLabel
} from '../components/Ui';

export interface WeekBucketRow {
  label: string;
  range: string;
  known: number;
  unconvertedText: string;
  namesText: string;
  deadline: boolean;
  isFirst: boolean;
  empty: boolean;
}

export interface TodayModel {
  today: string;
  displayZone: string;
  displayZoneShort: string;
  displayCurrency: string;
  projection: UpcomingProjection;
  totals: ConversionResult;
  pending: DecisionQueueEntry[];
  decided: DecisionQueueEntry[];
  expandedDecisions: DecisionQueueEntry[];
  foldedLabel: string;
  due: ReminderSchedule[];
  weeks: WeekBucketRow[];
  maxWeekKnown: number;
  decisionTerms: Map<string, SubscriptionTerm>;
  decisionCategories: Map<string, SubscriptionCategory>;
}

function mdStr(date: string): string {
  const p = parseLocalDate(date);
  return `${p.month}/${p.day}`;
}

export function todayModel(value: Ledger, today: string, asOf: number): TodayModel {
  const book = value.book;
  const projection = projectUpcomingCharges({ subscriptions: book.subscriptions, terms: book.terms, todayLocalDate: today });
  const totals = convertTotals(projection.totals, book.displayCurrency, book.fxRates, today);
  const due = value.reminders.filter((row) => row.backend === 'in_app_queue' && row.status !== 'canceled' &&
    Date.parse(row.fireAtUtc) <= asOf && book.subscriptions.some((sub) => sub.id === row.subscriptionId &&
      !sub.deletedAtUtc && sub.status === 'active' && sub.decisionState !== 'cancel_confirmed' &&
      (row.targetKind === 'renewal' ? sub.autoRenew : sub.decisionState !== 'keep')));
  const decisions = buildDecisionQueue(book.subscriptions, today);
  const pending = todayDecisionGroup(decisions, true);
  const decided = todayDecisionGroup(decisions, false);
  const decisionTerms = termsAt(book.terms, today);
  const decisionCategories = new Map<string, SubscriptionCategory>();
  for (const sub of book.subscriptions) decisionCategories.set(sub.id, sub.category);

  // Claude's exact 3 non-overlapping buckets: 本周 / 下周 / 之后
  const last = addDays(today, 30);
  const thisSunday = addDays(today, 6 - weekdayIndex(today));
  const nextSunday = addDays(thisSunday, 7);
  const ranges: Array<[string, string, string]> = [
    ['本周', today, thisSunday < last ? thisSunday : last]
  ];
  if (addDays(thisSunday, 1) <= last) {
    ranges.push(['下周', addDays(thisSunday, 1), nextSunday < last ? nextSunday : last]);
  }
  if (addDays(nextSunday, 1) <= last) {
    ranges.push(['之后', addDays(nextSunday, 1), last]);
  }

  const deadlines: string[] = decisions.filter((d) => d.needsAction && !!d.cancelByLocalDate)
    .map((d) => d.cancelByLocalDate as string);

  const weeks: WeekBucketRow[] = [];
  let maxKnown = 1;
  for (let i = 0; i < ranges.length; i++) {
    const label = ranges[i][0];
    const start = ranges[i][1];
    const end = ranges[i][2];
    let known = 0;
    const unconv = new Map<string, number>();
    const names: string[] = [];
    for (const c of projection.charges) {
      if (c.localDate < start || c.localDate > end) continue;
      const cv = convertedAmount(c.amountMinor, c.currency, book.displayCurrency, book.fxRates, today);
      if (cv === null) {
        unconv.set(c.currency, (unconv.get(c.currency) ?? 0) + c.amountMinor);
      } else {
        known += cv;
      }
      if (!names.includes(c.name)) names.push(c.name);
    }
    const unconvParts: string[] = [];
    unconv.forEach((minor: number, cur: string) => {
      unconvParts.push('+' + fmtCompactMoney(minor, cur));
    });
    const hasDeadline = deadlines.some((d) => d >= start && d <= end);
    const sameMonth = parseLocalDate(start).month === parseLocalDate(end).month;
    const rangeStr = start === end ? mdStr(start) : `${mdStr(start)}–${sameMonth ? parseLocalDate(end).day : mdStr(end)}`;
    if (known > maxKnown) maxKnown = known;
    weeks.push({
      label: label,
      range: rangeStr,
      known: known,
      unconvertedText: unconvParts.join(' '),
      namesText: names.join(' · '),
      deadline: hasDeadline,
      isFirst: i === 0,
      empty: known === 0 && unconvParts.length === 0
    });
  }

  const zoneParts = book.displayZone.split('/');
  const zoneShort = (zoneParts[zoneParts.length - 1] || book.displayZone).replace(/_/g, ' ');

  return {
    today: today,
    displayZone: book.displayZone,
    displayZoneShort: zoneShort,
    displayCurrency: book.displayCurrency,
    projection: projection,
    totals: totals,
    pending: pending,
    decided: decided,
    expandedDecisions: pending.concat(decided),
    foldedLabel: foldedDecisionsLabel(decided),
    due: due,
    weeks: weeks,
    maxWeekKnown: maxKnown,
    decisionTerms: decisionTerms,
    decisionCategories: decisionCategories
  };
}

@Component
export struct Today {
  @Prop palette: Palette = LIGHT;
  @Prop season: Season = 'winter';
  @Prop model: TodayModel;
  @Prop iconFiles: SubscriptionIconRef[] = [];
  @Prop filesDir: string = '';
  @Prop @Watch('rebuildQuotaOverview') usage: UsageView;
  @Prop usageEnabled: boolean = false;
  @Prop @Watch('rebuildQuotaOverview') relayState: RelayConnectionState | null = null;
  @Prop quotaLayout: QuotaLayout = 'bars';
  @Prop @Watch('rebuildQuotaOverview') liveQuotas: WidgetQuota[] = [];
  @Prop relayRefreshing: boolean = false;
  @State expandedCharges: boolean = false;
  @State showDecided: boolean = false;
  @State urgentQuotas: QuotaRowItem[] = [];
  @State okQuotas: QuotaRowItem[] = [];
  @State unknownQuotaCount: number = 0;
  @State overviewPairs: WidgetQuota[][] = [];
  @State overviewSummary: string = '';
  @State overviewCardFootnote: string = '';
  nameOf: (id: string) => string = () => '';
  changeDecision: (id: string, state: DecisionState) => void = () => {};
  openSubscription: (id: string) => void = () => {};
  openLink: (url: string) => void = () => {};
  openSubs: () => void = () => {};
  openUsage: () => void = () => {};

  aboutToAppear(): void {
    this.rebuildQuotaOverview();
  }

  private rebuildQuotaOverview(): void {
    const urgent: QuotaRowItem[] = [];
    const ok: QuotaRowItem[] = [];
    const plans: WidgetQuota[] = [];
    for (const row of this.usage.quotaRows) {
      if (row.lead.state === 'exhausted' || row.lead.state === 'runs_out') urgent.push(row);
      else if (row.lead.state === 'ok') ok.push(row);
      if (!this.relayState) {
        plans.push({
          name: row.subscription.name, window: row.lead.reading.window === 'monthly' ? 'monthly' : 'weekly',
          remainingFraction: row.lead.remainingFraction, state: row.lead.state,
          resetAtUtc: row.lead.resetAtUtc, runsOutAtUtc: row.lead.runsOutAtUtc
        });
      }
    }
    this.urgentQuotas = urgent;
    this.okQuotas = ok;
    this.unknownQuotaCount = this.usage.quotaRows.length - urgent.length - ok.length;

    const overview = this.relayState ? this.liveQuotas : plans;
    const pairs: WidgetQuota[][] = [];
    if (overview.length > 0) pairs.push(overview.slice(0, 2));
    if (overview.length > 2) pairs.push(overview.slice(2, 4));
    this.overviewPairs = pairs;
    let needsAttention = 0;
    let enough = 0;
    let unknown = 0;
    for (const quota of overview) {
      if (quota.state === 'exhausted' || quota.state === 'runs_out') needsAttention++;
      else if (quota.state === 'ok') enough++;
      else if (quota.state === 'unknown') unknown++;
    }
    this.overviewSummary = needsAttention > 0 ? `${needsAttention} 个套餐额度需要留意`
      : enough > 0 ? `${enough} 个套餐额度都够用` : '额度读数暂时未知';
    const notes: string[] = [];
    if (overview.length > 4) notes.push(`另有 ${overview.length - 4} 个套餐`);
    if (unknown > 0) notes.push(`${unknown} 个读数未知`);
    this.overviewCardFootnote = notes.join(' · ');
  }

  private quotaSummaryFootnote(): string {
    const urgent = this.urgentQuotas.length;
    const ok = this.okQuotas.length;
    const unknown = this.unknownQuotaCount;
    const parts: string[] = [];
    if (urgent > 2) parts.push(`另有 ${urgent - 2} 个也快用完`);
    if (urgent > 0 && ok > 0) parts.push(`${ok} 个够用`);
    if (unknown > 0) parts.push(`${unknown} 个读数未知，不按满额或 0 计`);
    return parts.join(' · ');
  }

  private quotaUrgentDesc(r: QuotaRowItem): string {
    const zone = this.model.displayZone;
    const nowMs = this.usage.nowMs;
    const reset = `${fmtSoon(r.lead.resetAtUtc, zone, nowMs)} 重置`;
    if (r.lead.state === 'exhausted') return `已用完 · ${reset}`;
    if (r.lead.runsOutAtUtc) {
      const etaMs = Date.parse(r.lead.runsOutAtUtc);
      const pace = Number.isFinite(etaMs) && etaMs <= nowMs
        ? '按上次速度可能已用完'
        : `照现在速度${fmtSoon(r.lead.runsOutAtUtc, zone, nowMs, false)}用完`;
      return `${pace} · ${reset}`;
    }
    return reset;
  }

  private weekBarWidth(known: number): string {
    if (known <= 0) return '0%';
    return `${Math.max(4, Math.min(100, Math.round((known / this.model.maxWeekKnown) * 100)))}%`;
  }

  @Builder
  forecastCard() {
    Column({ space: 0 }) {
      Column({ space: 10 }) {
        Row() {
          Text('未来 30 天预计扣款')
            .fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary)
            .layoutWeight(1)
          Text((this.model.projection.charges.length > 0 ? `${this.model.projection.charges.length} 笔 · ` : '') +
            `${fmtDateShort(this.model.projection.fromLocalDate, this.model.today)} – ${fmtDateShort(this.model.projection.toLocalDate, this.model.today)}`)
            .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        }.width('100%')

        if (this.model.projection.charges.length === 0) {
          Text('—').fontSize(34).lineHeight(40).fontWeight(FontWeight.Bold).fontColor(this.palette.textMuted)
        } else if (this.model.totals.complete) {
          Column({ space: 3 }) {
            AmountText({
              minor: this.model.totals.partialConvertedMinor,
              currency: this.model.totals.targetCurrency,
              amountSize: 'display',
              palette: this.palette
            })
            if (this.model.totals.originalTotals.length > 1 ||
              this.model.totals.originalTotals[0]?.currency !== this.model.totals.targetCurrency) {
              Text('原币 ' + this.model.totals.originalTotals.map((t) => formatMinor(t.amountMinor, t.currency)).join(' + ') +
                (STORE_OFFLINE ? ' · 按手动或内置参考汇率折算' : ' · 按已录汇率折算'))
                .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }
          }.alignItems(HorizontalAlign.Start)
        } else {
          Column({ space: 4 }) {
            Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Baseline }) {
              ForEach(this.model.totals.originalTotals, (row: MoneyAmount, idx: number) => {
                Row({ space: 6 }) {
                  if (idx > 0) {
                    Text('+').fontSize(20).fontColor(this.palette.textMuted)
                  }
                  AmountText({
                    minor: row.amountMinor,
                    currency: row.currency,
                    amountSize: idx === 0 ? 'display' : 'title',
                    palette: this.palette
                  })
                }.margin({ right: 10 })
              }, (row: MoneyAmount) => `${row.currency}:${row.amountMinor}`)
            }
            if (this.model.totals.partialConvertedMinor > 0) {
              Text(`其中可折算部分 ≈ ${formatMinor(this.model.totals.partialConvertedMinor, this.model.displayCurrency)}（不含 ${this.model.totals.missingCurrencies.join('、')}）`)
                .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }
          }.alignItems(HorizontalAlign.Start)
        }

        // 本周 / 下周 / 之后 horizontal proportional bars (exact Claude WeeklyBuckets!)
        if (this.model.projection.charges.length > 0) {
          Column({ space: 0 }) {
            line(this.palette)
            Column({ space: 2 }) {
              ForEach(this.model.weeks, (w: WeekBucketRow) => {
                Row({ space: 10 }) {
                  Column({ space: 1 }) {
                    Row({ space: 4 }) {
                      Text(w.label)
                        .fontSize(caption.size)
                        .fontWeight(w.isFirst ? FontWeight.Medium : FontWeight.Regular)
                        .fontColor(w.isFirst ? this.palette.textPrimary : this.palette.textSecondary)
                      if (w.deadline) {
                        Row().width(5).height(5).borderRadius(3).backgroundColor(this.palette.statusWarning)
                      }
                    }.alignItems(VerticalAlign.Center)
                    Text(w.range).fontSize(10).lineHeight(12).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                  }.width(58).alignItems(HorizontalAlign.Start)

                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      if (w.known > 0) {
                        Row()
                          .height(6).width(this.weekBarWidth(w.known))
                          .borderRadius(Radius.full)
                          .backgroundColor(this.palette.textPrimary)
                          .opacity(w.isFirst ? 1 : 0.45)
                      } else {
                        Row().height(1).width('100%').backgroundColor(this.palette.borderDefault)
                      }
                      if (w.unconvertedText.length > 0) {
                        Text(w.unconvertedText).fontSize(10).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
                      }
                    }.width('100%').alignItems(VerticalAlign.Center)
                    if (!w.empty && w.namesText.length > 0) {
                      Text(w.namesText)
                        .fontSize(10.5).lineHeight(13).fontColor(this.palette.textMuted)
                        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)

                  Text(w.empty ? '—' : w.known > 0 ? formatMinor(w.known, this.model.displayCurrency) : '')
                    .fontSize(body.size)
                    .fontWeight(w.isFirst && !w.empty ? FontWeight.Medium : FontWeight.Regular)
                    .fontColor(w.empty ? this.palette.textMuted : this.palette.textPrimary)
                    .fontFeature('tnum 1')
                }
                .width('100%')
                .padding({ top: 7, bottom: 7 })
                .alignItems(VerticalAlign.Center)
              }, (w: WeekBucketRow) => `${w.label}:${w.known}:${w.unconvertedText}:${w.deadline}`)
            }.padding({ top: 6 })
          }.width('100%')
        }

        if (!this.model.totals.complete && this.model.projection.charges.length > 0) {
          NoticeBox({
            message: `暂缺 ${this.model.totals.missingCurrencies.map((c) => `${c}→${this.model.displayCurrency}`).join('、')} 汇率` +
              (STORE_OFFLINE ? '，请在设置中手动添加。相关金额暂不合计。' : '，将自动联网获取；相关金额暂不合计'),
            tone: 'warning',
            palette: this.palette
          })
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: Spacing.cardPad, bottom: 12 })

      // Upcoming charges with DateTile calendar leaves
      if (this.model.projection.charges.length > 0) {
        line(this.palette)
        Column({ space: 0 }) {
          ForEach(
            this.expandedCharges ? this.model.projection.charges : this.model.projection.charges.slice(0, 3),
            (charge: UpcomingCharge, idx: number) => {
              if (idx > 0) line(this.palette, 68)
              Row({ space: 12 }) {
                DateTile({ date: charge.localDate, today: this.model.today, palette: this.palette })
                Column({ space: 2 }) {
                  Text(charge.name)
                    .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(fmtRelativeDays(diffDays(this.model.today, charge.localDate)))
                    .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                AmountText({ minor: charge.amountMinor, currency: charge.currency, amountSize: 'body', palette: this.palette })
              }
              .width('100%')
              .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 10, bottom: 10 })
              .onClick(() => this.openSubscription(charge.subscriptionId))
            },
            (charge: UpcomingCharge) => `${charge.subscriptionId}:${charge.localDate}:${charge.termId}`
          )
        }.width('100%')

        if (this.model.projection.charges.length > 3) {
          line(this.palette)
          Row({ space: 4 }) {
            Text(this.expandedCharges ? '收起' : `查看全部 ${this.model.projection.charges.length} 笔`)
              .fontSize(caption.size).fontColor(this.palette.textSecondary)
            SymbolGlyph(this.expandedCharges ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(12).fontColor([this.palette.textSecondary])
          }
          .width('100%').height(40).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
          .onClick(() => { this.expandedCharges = !this.expandedCharges; })
        }
      }
    }
    .width('100%')
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
    .clip(true)
    .shadow(cardShadow(this.palette))
  }

  @Builder
  decisionSection() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text('需要做决定').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        if (this.model.pending.length > 0) {
          Text(`${this.model.pending.length} 项`).fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        }
      }.width('100%').padding({ left: 4, right: 4 })

      Column({ space: 0 }) {
        if (this.model.pending.length === 0 && this.model.decided.length === 0) {
          Column({ space: 6 }) {
            Text('没有待处理的续费').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
            Text('活跃订阅的取消截止日会出现在这里。').fontSize(caption.size).fontColor(this.palette.textMuted)
            Button('去添加订阅', { type: ButtonType.Normal })
              .height(34).fontSize(caption.size).fontColor(this.palette.textPrimary)
              .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
              .margin({ top: 6 })
              .onClick(() => this.openSubs())
          }.width('100%').padding({ top: 26, bottom: 26, left: 16, right: 16 }).alignItems(HorizontalAlign.Center)
        } else {
          if (this.model.pending.length === 0) {
            Text('全部已决定，暂时没有需要处理的项目。')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
              .padding(Spacing.cardPad).width('100%')
          }
          ForEach(this.showDecided ? this.model.expandedDecisions : this.model.pending, (e: DecisionQueueEntry, idx: number) => {
            if (idx > 0) line(this.palette, Spacing.cardPad)
            Column({ space: 12 }) {
              Row({ space: 12 }) {
                SubscriptionIcon({
                  name: e.name, category: this.model.decisionCategories.get(e.subscriptionId) ?? 'other',
                  imageUri: customIconUri(this.filesDir, subscriptionIconFile(this.iconFiles, e.subscriptionId)),
                  tileSize: 40, markSize: 19, palette: this.palette
                })
                Column({ space: 3 }) {
                  Row({ space: 6 }) {
                    Text(e.name)
                      .fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                    if (!e.autoRenew) {
                      StatusBadge({ label: '手动续费', tone: 'outline', palette: this.palette })
                    }
                  }.width('100%')

                  Text(`${e.cancelByKnown ? '' : '截止日未知 · '}${fmtDateShort(e.nextRenewalLocalDate, this.model.today)}续费`)
                    .fontSize(caption.size).fontColor(this.palette.textMuted)
                    .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .layoutWeight(1).alignItems(HorizontalAlign.Start)
                .onClick(() => this.openSubscription(e.subscriptionId))

                Column({ space: 4 }) {
                  if (this.model.decisionTerms.get(e.subscriptionId)) {
                    AmountText({
                      minor: (this.model.decisionTerms.get(e.subscriptionId) as SubscriptionTerm).amountMinor,
                      currency: (this.model.decisionTerms.get(e.subscriptionId) as SubscriptionTerm).currency,
                      amountSize: 'body',
                      palette: this.palette
                    })
                  }
                  if (e.daysUntilCancelBy !== null) {
                    StatusBadge({
                      label: e.daysUntilCancelBy < 0 ? '已过截止日'
                        : (e.daysUntilCancelBy === 0 ? '今天截止' : `${e.daysUntilCancelBy}天截止`),
                      tone: e.daysUntilCancelBy < 0 ? 'danger' : (e.daysUntilCancelBy <= 3 ? 'warning' : 'neutral'),
                      palette: this.palette
                    })
                  }
                  if (!STORE_OFFLINE && e.cancelActionUrl && !isRestrictedDirectOpenUrl(e.cancelActionUrl)) {
                    Row({ space: 2 }) {
                      Text('退订').fontSize(micro.size).fontColor(this.palette.textMuted)
                      SymbolGlyph($r('sys.symbol.link')).fontSize(10).fontColor([this.palette.textMuted])
                    }.onClick(() => this.openLink(e.cancelActionUrl as string))
                  }
                }.alignItems(HorizontalAlign.End)
              }.width('100%').alignItems(VerticalAlign.Center)

              DecisionControl({
                value: e.decisionState,
                compact: true,
                palette: this.palette,
                onChange: (next: DecisionState) => this.changeDecision(e.subscriptionId, next)
              })
            }
            .width('100%')
            .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 14, bottom: 14 })
            .opacity(e.decisionState === 'undecided' ? 1 : 0.78)
            .id('decision-row-' + e.subscriptionId)
          }, (e: DecisionQueueEntry) => JSON.stringify([
            e.subscriptionId, e.name, e.decisionState, e.cancelByKnown, e.daysUntilCancelBy, e.nextRenewalLocalDate,
            e.cancelActionUrl, e.autoRenew, this.model.decisionCategories.get(e.subscriptionId) ?? 'other',
            subscriptionIconFile(this.iconFiles, e.subscriptionId)
          ]))

          if (this.model.decided.length > 0) {
            line(this.palette)
            Row() {
              Text(this.showDecided ? '隐藏已决定的项目' : this.model.foldedLabel)
                .fontSize(caption.size).fontColor(this.palette.textSecondary)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .padding({ left: Spacing.cardPad, right: Spacing.cardPad })
            }
            .width('100%').height(40).justifyContent(FlexAlign.Center)
            .onClick(() => { this.showDecided = !this.showDecided; })
          }
        }
      }
      .width('100%')
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .clip(true)
      .shadow(cardShadow(this.palette))
    }.width('100%')
  }

  private overviewTone(q: WidgetQuota): 'neutral' | 'warning' | 'danger' {
    return q.state === 'exhausted' ? 'danger' : q.state === 'runs_out' ? 'warning' : 'neutral';
  }

  private overviewColor(q: WidgetQuota): string {
    if (q.state === 'exhausted') return this.palette.statusDanger;
    if (q.state === 'runs_out') return this.palette.statusWarning;
    return q.state === 'unknown' ? this.palette.textMuted : this.palette.textPrimary;
  }

  @Builder
  quotaTile(q: WidgetQuota) {
    Row({ space: 6 }) {
      RingMeter({
        value: q.remainingFraction, diameter: 40, stroke: 4, palette: this.palette,
        arc: q.state === 'ok' ? this.palette.accentPrimary : this.overviewColor(q),
        label: `${q.name}剩余 ${q.remainingFraction === null ? '未知' : Math.round(q.remainingFraction * 100) + '%'}`,
        centerText: q.remainingFraction === null ? '—' : `${Math.round(q.remainingFraction * 100)}%`,
        centerColor: this.overviewColor(q),
        centerSize: 11,
        centerWeight: FontWeight.Bold
      })
      Column({ space: 3 }) {
        Text(q.name).fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(q.state === 'unknown' ? '读数未知' : q.state === 'exhausted' ? '已用完' :
          q.runsOutAtUtc ? `${fmtSoon(q.runsOutAtUtc, this.model.displayZone, this.usage.nowMs, false)}用完` : '够用')
          .fontSize(micro.size).fontColor(q.state === 'ok' ? this.palette.textMuted : this.overviewColor(q))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.layoutWeight(1).padding(7).backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
  }

  @Builder
  overviewCards() {
    Text(this.overviewSummary).fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
    ForEach(this.overviewPairs, (pair: WidgetQuota[]) => {
      Row({ space: 8 }) {
        this.quotaTile(pair[0])
        if (pair.length > 1) {
          this.quotaTile(pair[1])
        } else {
          Blank().layoutWeight(1)
        }
      }.width('100%')
    }, (pair: WidgetQuota[], index: number) => `${index}:${JSON.stringify(pair)}`)
    if (this.overviewCardFootnote) {
      Text(this.overviewCardFootnote).fontSize(micro.size).fontColor(this.palette.textMuted)
    }
  }

  @Builder
  usageOverviewSection() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text('套餐额度').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        if (!this.relayState) {
          MockTag({ palette: this.palette })
        }
      }.width('100%').padding({ left: 4, right: 4 })

      Row({ space: 10 }) {
        Column({ space: 8 }) {
          if (this.relayState && (this.relayState.state !== 'paired' || this.relayState.lastError)) {
            Text(relayStatusLabel(this.relayState)).fontSize(caption.size).fontColor(this.palette.statusWarning)
          }
          if (this.quotaLayout === 'cards' && this.overviewPairs.length > 0) {
            this.overviewCards()
          } else if (this.relayState) {
            if (this.liveQuotas.length === 0) {
              Text(this.relayRefreshing ? '正在获取额度…' : this.relayState.lastError ? '暂时没能获取额度' : '暂无周额度读数')
                .fontSize(body.size).fontColor(this.palette.textSecondary)
            }
            ForEach(this.liveQuotas.slice(0, 2), (quota: WidgetQuota) => {
              Column({ space: 4 }) {
                Row({ space: 8 }) {
                  Text(quota.name).layoutWeight(1).fontSize(body.size).fontColor(this.palette.textPrimary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(quota.remainingFraction === null ? '未知' : `剩余 ${(quota.remainingFraction * 100).toFixed(1)}%`)
                    .fontSize(body.size).fontColor(this.overviewColor(quota))
                }.width('100%')
                if (quota.remainingFraction !== null) {
                  ProgressTrack({ ratio: quota.remainingFraction, trackHeight: 4, tone: this.overviewTone(quota), palette: this.palette })
                }
              }.width('100%')
            }, (quota: WidgetQuota, index: number) => `${index}:${quota.name}:${quota.state}:${quota.remainingFraction}`)
            if (this.liveQuotas.length > 2) {
              Text(`另有 ${this.liveQuotas.length - 2} 个额度池`).fontSize(caption.size).fontColor(this.palette.textMuted)
            }
          } else if (this.usage.quotaRows.length === 0) {
            Text('还没有额度数据')
              .fontSize(body.size).fontColor(this.palette.textSecondary)
          } else if (this.urgentQuotas.length > 0) {
            ForEach(this.urgentQuotas.slice(0, 2), (r: QuotaRowItem, idx: number) => {
              Column({ space: 2 }) {
                Row({ space: 8 }) {
                  Text(r.subscription.name)
                    .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                  Text(`${Math.round((r.lead.remainingFraction ?? 0) * 100)}%`)
                    .fontSize(20).lineHeight(24).fontWeight(FontWeight.Bold)
                    .fontColor(r.lead.state === 'exhausted' ? this.palette.statusDanger : this.palette.statusWarning)
                    .fontFeature('tnum 1')
                }.width('100%').alignItems(VerticalAlign.Bottom)
                ProgressTrack({ ratio: r.lead.remainingFraction ?? 0, trackHeight: 4,
                  tone: r.lead.state === 'exhausted' ? 'danger' : 'warning', palette: this.palette })
                Text(this.quotaUrgentDesc(r))
                  .fontSize(caption.size)
                  .fontColor(r.lead.state === 'exhausted' ? this.palette.statusDanger : this.palette.statusWarning)
                  .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.width('100%').alignItems(HorizontalAlign.Start)
            }, (r: QuotaRowItem, idx: number) => `${idx}:${r.subscription.id}:${r.lead.state}:${r.lead.remainingFraction ?? 'u'}:${r.lead.resetAtUtc}`)
          } else if (this.okQuotas.length > 0) {
            Column({ space: 2 }) {
              Text(`${this.okQuotas.length} 个套餐额度都够用`)
                .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
              ProgressTrack({ ratio: this.okQuotas[0].lead.remainingFraction ?? 0, trackHeight: 4, palette: this.palette })
              Text(`剩得最少：${this.okQuotas[0].subscription.name} ${Math.round((this.okQuotas[0].lead.remainingFraction ?? 0) * 100)}% · ${fmtSoon(this.okQuotas[0].lead.resetAtUtc, this.model.displayZone, this.usage.nowMs)} 重置`)
                .fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.width('100%').alignItems(HorizontalAlign.Start)
          } else {
            Text('当前套餐额度读数均为未知')
              .fontSize(body.size).fontColor(this.palette.textSecondary)
          }

          if (!this.relayState && this.quotaLayout === 'bars' && this.quotaSummaryFootnote().length > 0) {
            Text(this.quotaSummaryFootnote())
              .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(15).fontColor([this.palette.textMuted])
      }
      .width('100%').padding(Spacing.cardPad).alignItems(VerticalAlign.Top)
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette))
      .onClick(() => this.openUsage())
    }.width('100%')
  }

  build() {
    Column({ space: Spacing.sectionGap }) {
      // Claude PageHeader with seasonal HeaderArt as a direct reactive child (0-height unclipped art layer)
      Stack({ alignContent: Alignment.TopStart }) {
        Row() {
          HeaderArt({ page: 'today', season: this.season, palette: this.palette })
        }
        .width('100%')
        .height(0)
        .justifyContent(FlexAlign.End)
        .alignItems(VerticalAlign.Top)
        .offset({ x: 16, y: -14 })
        .hitTestBehavior(HitTestMode.None)

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(this.model.pending.length > 0
              ? `${this.model.pending.length} 项待决定` : '一切就绪')
              .fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            Text('·').fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted)
            Row({ space: 3 }) {
              SymbolGlyph($r('sys.symbol.worldclock')).fontSize(11).fontColor([this.palette.textMuted])
              Text(this.model.displayZoneShort).fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted)
            }.alignItems(VerticalAlign.Center)
          }.height(16).alignItems(VerticalAlign.Center)
          Text(fmtDateWeek(this.model.today))
            .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
            .fontColor(this.palette.textPrimary).fontFeature('tnum 1')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 4, right: 4, top: 10, bottom: 4 })
      }
      .width('100%')

      // In-app due reminders if any
      if (this.model.due.length > 0) {
        Column({ space: 6 }) {
          Text('应用内到期提醒').fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.statusWarning)
          ForEach(this.model.due, (row: ReminderSchedule) => {
            Text(`${this.nameOf(row.subscriptionId)} · ${row.targetKind === 'cancel_by' ? '取消截止 ' : '续费 '}${row.billingOccurrence} · ${row.presentation === 'same_day_all_day' ? '今日日程（无定时提醒）' : reminderLabel(row.status)}`)
              .fontSize(body.size).fontColor(this.palette.statusWarning)
              .onClick(() => this.openSubscription(row.subscriptionId))
          }, (row: ReminderSchedule) => `${row.id}:${row.status}:${row.presentation}`)
        }.attributeModifier(new SurfaceModifier(this.palette))
      }

      this.forecastCard()
      this.decisionSection()
      if (!STORE_OFFLINE && this.usageEnabled) {
        this.usageOverviewSection()
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
