import { STORE_OFFLINE } from '../core/edition';
import { SubscriptionIconRef, subscriptionIconFile } from '../core/customIcon';
import { customIconUri } from '../platform/CustomIconFiles';
import { QuotaLayout } from '../core/layouts';
import { RingMeter } from '../components/RingMeter';
import { MoneyAmount, Subscription, SubscriptionCategory, SubscriptionStatus, SubscriptionTerm } from '../core/types';
import { approxCycleDays, retreatRenewal } from '../core/cycle';
import { diffDays } from '../core/localDate';
import { ConversionResult, convertTotals, formatMinor } from '../core/money';
import { termsAt } from '../core/terms';
import { CATEGORIES } from '../core/validation';
import { Season } from '../core/season';
import { FxRate } from '../core/types';
import { pointLightVisualEffect } from '../platform/HarmonyFeatures';
import { hapticTap } from '../platform/Haptics';
import { Layout, Palette, LIGHT, Radius, Spacing, body, caption, cardTitle, micro } from '../theme/Tokens';
import { HeaderArt } from '../components/HeaderArt';
import {
  AmountText, CycleProgressBar, StatusBadge, SubscriptionIcon, billingCycleProgress, cardShadow, categoryLabel,
  decisionLabel, decisionTone, fmtDateShort, fmtRelativeDays, statusLabel, unitShort
} from '../components/Ui';

type StatusFilter = 'all' | SubscriptionStatus;
const STATUS_FILTERS: StatusFilter[] = ['all', 'active', 'paused', 'canceled'];
const STATUS_GROUPS: SubscriptionStatus[] = ['active', 'paused', 'canceled'];

interface MonthlyStats {
  count: number;
  conv: ConversionResult;
  next: Subscription | null;
}

@Component
export struct Subs {
  @Prop palette: Palette = LIGHT;
  @Prop season: Season = 'winter';
  @Prop @Watch('recompute') subscriptions: Subscription[] = [];
  @Prop @Watch('recompute') terms: SubscriptionTerm[] = [];
  @Prop @Watch('recompute') fxRates: FxRate[] = [];
  @Prop @Watch('recompute') displayCurrency: string = 'CNY';
  @Prop @Watch('recompute') today: string = '';
  @Prop pointLight: boolean = true;
  @Prop springOverscroll: boolean = true;
  @Prop iconFiles: SubscriptionIconRef[] = [];
  @Prop filesDir: string = '';
  @Prop @Watch('closeSwipes') listLayout: QuotaLayout = 'bars';
  @Prop topPad: number = 8;
  @Prop bottomPad: number = 96;
  @Prop leftPad: number = Spacing.pageX;
  @Prop rightPad: number = Spacing.pageX;
  @State @Watch('recomputeFiltered') query: string = '';
  @State @Watch('recomputeFiltered') statusFilter: StatusFilter = 'all';
  @State @Watch('recomputeFiltered') categoryFilter: string = 'all';
  @State liveList: Subscription[] = [];
  @State activeCount: number = 0;
  @State pausedCount: number = 0;
  @State canceledCount: number = 0;
  @State categoriesList: SubscriptionCategory[] = [];
  @State filteredList: Subscription[] = [];
  @State activeGroupList: Subscription[] = [];
  @State pausedGroupList: Subscription[] = [];
  @State canceledGroupList: Subscription[] = [];
  @State activeGroupCards: Subscription[][] = [];
  @State pausedGroupCards: Subscription[][] = [];
  @State canceledGroupCards: Subscription[][] = [];
  @State stats: MonthlyStats = { count: 0, conv: convertTotals([], 'CNY', [], ''), next: null };
  private termBySub: Map<string, SubscriptionTerm> = new Map();
  private prevDateBySub: Map<string, string> = new Map();
  listScroller: ListScroller = new ListScroller();
  open: (id: string) => void = () => {};
  editSub: (sub: Subscription) => void = () => {};
  removeSub: (id: string) => void = () => {};
  openTemplatePicker: () => void = () => {};

  private closeSwipes(): void {
    try {
      this.listScroller.closeAllSwipeActions();
    } catch (_) {}
  }

  private visibleGroups(): SubscriptionStatus[] {
    return STATUS_GROUPS.filter((st) => this.groupItems(st).length > 0);
  }

  aboutToAppear(): void {
    this.recompute();
  }

  private recompute(): void {
    const live = this.subscriptions.filter((s) => !s.deletedAtUtc);
    let act = 0;
    let psd = 0;
    let cnc = 0;
    const seenCat = new Set<SubscriptionCategory>();
    const termMap = termsAt(this.terms, this.today);
    const prevMap = new Map<string, string>();
    const recurring: Subscription[] = [];
    const monthly: MoneyAmount[] = [];

    for (const s of live) {
      if (s.status === 'active') act += 1;
      else if (s.status === 'paused') psd += 1;
      else cnc += 1;
      seenCat.add(s.category);
      const t = termMap.get(s.id) ?? null;
      prevMap.set(s.id, s.status === 'active' && s.autoRenew ? this.computePrevDate(s, t) : '');
      if (s.status === 'active' && s.autoRenew && s.decisionState !== 'cancel_confirmed') {
        recurring.push(s);
        if (t) {
          monthly.push({
            currency: t.currency,
            amountMinor: Math.round((t.amountMinor * (365.2425 / 12)) / approxCycleDays(t.cycleUnit, t.cycleInterval))
          });
        }
      }
    }

    const conv = convertTotals(monthly, this.displayCurrency, this.fxRates, this.today);
    const nextRecurring = recurring.slice().sort((a, b) => a.nextRenewalLocalDate.localeCompare(b.nextRenewalLocalDate));

    this.termBySub = termMap;
    this.prevDateBySub = prevMap;
    this.liveList = live;
    this.activeCount = act;
    this.pausedCount = psd;
    this.canceledCount = cnc;
    this.categoriesList = CATEGORIES.filter((c) => seenCat.has(c));
    this.stats = { count: recurring.length, conv: conv, next: nextRecurring.length > 0 ? nextRecurring[0] : null };
    this.recomputeFiltered();
  }

  private recomputeFiltered(): void {
    const q = this.query.trim().toLowerCase();
    const filtered = this.liveList
      .filter((s) => this.statusFilter === 'all' || s.status === this.statusFilter)
      .filter((s) => this.categoryFilter === 'all' || s.category === this.categoryFilter)
      .filter((s) => q.length === 0 || s.name.toLowerCase().includes(q) || s.notes.toLowerCase().includes(q) ||
        categoryLabel(s.category).includes(q))
      .sort((a, b) => {
        const ra = a.status === 'active' ? 0 : a.status === 'paused' ? 1 : 2;
        const rb = b.status === 'active' ? 0 : b.status === 'paused' ? 1 : 2;
        return ra !== rb ? ra - rb : a.nextRenewalLocalDate.localeCompare(b.nextRenewalLocalDate);
      });

    this.filteredList = filtered;
    this.activeGroupList = filtered.filter((s) => s.status === 'active');
    this.pausedGroupList = filtered.filter((s) => s.status === 'paused');
    this.canceledGroupList = filtered.filter((s) => s.status === 'canceled');
    this.activeGroupCards = this.pairItems(this.activeGroupList);
    this.pausedGroupCards = this.pairItems(this.pausedGroupList);
    this.canceledGroupCards = this.pairItems(this.canceledGroupList);
  }

  private countFor(st: StatusFilter): number {
    if (st === 'all') return this.liveList.length;
    if (st === 'active') return this.activeCount;
    if (st === 'paused') return this.pausedCount;
    return this.canceledCount;
  }

  private groupItems(st: SubscriptionStatus): Subscription[] {
    if (st === 'active') return this.activeGroupList;
    if (st === 'paused') return this.pausedGroupList;
    return this.canceledGroupList;
  }

  private computePrevDate(sub: Subscription, t: SubscriptionTerm | null): string {
    if (!t) return '';
    try {
      return retreatRenewal(sub.nextRenewalLocalDate, {
        anchorDay: sub.anchorDay,
        cycleUnit: t.cycleUnit,
        cycleInterval: t.cycleInterval,
        monthEndPolicy: sub.monthEndPolicy
      });
    } catch (_) {
      return '';
    }
  }

  @Builder
  statsStrip() {
    Row({ space: 0 }) {
      Column({ space: 2 }) {
        Text('折合每月').fontSize(micro.size).fontColor(this.palette.textMuted)
        Row({ space: 3 }) {
          if (!this.stats.conv.complete && this.stats.conv.partialConvertedMinor === 0) {
            if (this.stats.conv.unconvertedTotals.length > 0) {
              AmountText({
                minor: this.stats.conv.unconvertedTotals[0].amountMinor,
                currency: this.stats.conv.unconvertedTotals[0].currency,
                amountSize: 'title',
                palette: this.palette
              })
            } else {
              Text('—').fontSize(22).fontWeight(FontWeight.Medium).fontColor(this.palette.textMuted)
            }
          } else {
            Text('≈').fontSize(caption.size).fontColor(this.palette.textMuted)
            AmountText({
              minor: this.stats.conv.partialConvertedMinor,
              currency: this.displayCurrency,
              amountSize: 'title',
              palette: this.palette
            })
          }
        }.alignItems(VerticalAlign.Bottom).margin({ top: 2 })

        Text(this.stats.conv.complete
          ? `${this.stats.count} 个自动续费订阅`
          : (this.stats.conv.unconvertedTotals.length > 0
            ? `另有 ${this.stats.conv.unconvertedTotals.map((u) => formatMinor(u.amountMinor, u.currency)).join(' + ')} 未折算`
            : (STORE_OFFLINE ? '暂缺汇率，请在设置中添加' : '缺汇率，未折算')))
          .fontSize(micro.size)
          .fontColor(this.stats.conv.complete ? this.palette.textMuted : this.palette.statusWarning)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).fontFeature('tnum 1')
        if (STORE_OFFLINE && !this.stats.conv.complete) {
          Text('可在设置中手动添加汇率').fontSize(micro.size).fontColor(this.palette.textMuted)
        }
      }
      .layoutWeight(135).padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
      .alignItems(HorizontalAlign.Start)

      Divider().vertical(true).height(64).color(this.palette.borderDefault).strokeWidth(0.8)

      Column({ space: 2 }) {
        Text('下次续费').fontSize(micro.size).fontColor(this.palette.textMuted)
        if (this.stats.next) {
          Text(fmtDateShort((this.stats.next as Subscription).nextRenewalLocalDate, this.today))
            .fontSize(21).lineHeight(27).fontWeight(FontWeight.Medium).letterSpacing(-0.3)
            .fontColor(this.palette.textPrimary).fontFeature('tnum 1').margin({ top: 2 })
          Text((this.stats.next as Subscription).name)
            .fontSize(micro.size).fontColor(this.palette.textMuted)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        } else {
          Text('—').fontSize(22).lineHeight(27).fontColor(this.palette.textMuted).margin({ top: 2 })
        }
      }
      .layoutWeight(100).padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
    .shadow(cardShadow(this.palette))
  }

  @Builder
  rowSwipeActions(sub: Subscription) {
    Row({ space: 0 }) {
      Column({ space: 3 }) {
        SymbolGlyph($r('sys.symbol.square_and_pencil'))
          .fontSize(16)
          .fontColor([this.palette.accentOnPrimary])
        Text('编辑')
          .fontSize(micro.size)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.accentOnPrimary)
      }
      .width(68)
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .backgroundColor(this.palette.accentPrimary)
      .accessibilityText('编辑订阅')
      .onClick(() => {
        hapticTap();
        this.closeSwipes();
        this.editSub(sub);
      })

      Column({ space: 3 }) {
        SymbolGlyph($r('sys.symbol.trash'))
          .fontSize(16)
          .fontColor(['#FFFFFF'])
        Text('删除')
          .fontSize(micro.size)
          .fontWeight(FontWeight.Medium)
          .fontColor('#FFFFFF')
      }
      .width(68)
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
      .backgroundColor(this.palette.statusDanger)
      .accessibilityText('删除订阅')
      .onClick(() => {
        this.closeSwipes();
        this.removeSub(sub.id);
      })
    }.height('100%')
  }

  @Builder
  subRow(sub: Subscription) {
    Row({ space: 12 }) {
      SubscriptionIcon({ name: sub.name, category: sub.category,
        imageUri: customIconUri(this.filesDir, subscriptionIconFile(this.iconFiles, sub.id)),
        dim: sub.status !== 'active', palette: this.palette })

      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(sub.name)
            .fontSize(body.size).fontWeight(FontWeight.Medium)
            .fontColor(sub.status === 'active' ? this.palette.textPrimary : this.palette.textSecondary)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          if (sub.status === 'active' && sub.decisionState !== 'keep') {
            StatusBadge({ label: decisionLabel(sub.decisionState), tone: decisionTone(sub.decisionState), palette: this.palette })
          }
        }.width('100%').alignItems(VerticalAlign.Center)

        Text(this.renewalText(sub, false))
          .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })

        if ((this.prevDateBySub.get(sub.id) ?? '').length > 0) {
          Column() {
            CycleProgressBar({
              prev: this.prevDateBySub.get(sub.id) as string,
              next: sub.nextRenewalLocalDate,
              today: this.today,
              palette: this.palette
            })
          }.width('100%').margin({ top: 4 })
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)

      if (this.termBySub.get(sub.id)) {
        Column({ space: 1 }) {
          AmountText({
            minor: (this.termBySub.get(sub.id) as SubscriptionTerm).amountMinor,
            currency: (this.termBySub.get(sub.id) as SubscriptionTerm).currency,
            amountSize: 'body',
            muted: sub.status !== 'active',
            palette: this.palette
          })
          Text('/' +
            ((this.termBySub.get(sub.id) as SubscriptionTerm).cycleInterval > 1
              ? String((this.termBySub.get(sub.id) as SubscriptionTerm).cycleInterval) : '') +
            unitShort((this.termBySub.get(sub.id) as SubscriptionTerm).cycleUnit))
            .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        }.alignItems(HorizontalAlign.End)
      }
    }
    .width('100%')
    .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
    .backgroundColor(this.palette.bgSurface)
    .onClick(() => {
      this.closeSwipes();
      this.open(sub.id);
    })
  }

  private renewalText(sub: Subscription, showCycle: boolean): string {
    const next = fmtDateShort(sub.nextRenewalLocalDate, this.today);
    if (sub.status !== 'active') return `${statusLabel(sub.status)} · 原定 ${next}`;
    if (!sub.autoRenew) return `手动续费 · ${categoryLabel(sub.category)}`;
    if (showCycle) return `${next}续费`;
    return `${fmtRelativeDays(diffDays(this.today, sub.nextRenewalLocalDate))}续费 · ${next}`;
  }

  private cardPairs(status: SubscriptionStatus): Subscription[][] {
    if (status === 'active') return this.activeGroupCards;
    if (status === 'paused') return this.pausedGroupCards;
    return this.canceledGroupCards;
  }

  private pairItems(items: Subscription[]): Subscription[][] {
    const rows: Subscription[][] = [];
    for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2));
    return rows;
  }

  private subKey(sub: Subscription): string {
    return JSON.stringify([sub.id, sub.updatedAtUtc, sub.category, subscriptionIconFile(this.iconFiles, sub.id)]);
  }

  private cardKey(pair: Subscription[]): string {
    return JSON.stringify(pair.map((sub) => this.subKey(sub)));
  }

  @Builder
  subCard(sub: Subscription, term: SubscriptionTerm | null, prev: string) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        if (prev.length > 0) {
          RingMeter({
            value: billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).fraction,
            arc: diffDays(this.today, sub.nextRenewalLocalDate) <= 3 ? this.palette.statusWarning : this.palette.textSecondary,
            palette: this.palette,
            label: `距离续费 ${billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left} 天`,
            centerText: billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left === 0
              ? '今天' : String(billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left),
            centerSub: billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left > 0 ? '天' : '',
            centerColor: billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left <= 3
              ? this.palette.statusWarning : this.palette.textPrimary,
            centerSubColor: billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left <= 3
              ? this.palette.statusWarning : this.palette.textMuted,
            centerSize: billingCycleProgress(prev, sub.nextRenewalLocalDate, this.today).left === 0 ? micro.size : body.size,
            centerWeight: FontWeight.Bold
          })
        } else {
          SubscriptionIcon({ name: sub.name, category: sub.category, dim: sub.status !== 'active',
            imageUri: customIconUri(this.filesDir, subscriptionIconFile(this.iconFiles, sub.id)),
            tileSize: 44, palette: this.palette })
        }
        if (term) {
          Column({ space: 1 }) {
            Text(formatMinor(term.amountMinor, term.currency))
              .fontSize(body.size).fontWeight(FontWeight.Medium).fontFeature('tnum 1')
              .fontColor(sub.status === 'active' ? this.palette.textPrimary : this.palette.textSecondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text('/' + (term.cycleInterval > 1 ? String(term.cycleInterval) : '') + unitShort(term.cycleUnit))
              .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
          }.layoutWeight(1).alignItems(HorizontalAlign.End)
        }
      }.width('100%').alignItems(VerticalAlign.Top)

      Row({ space: 4 }) {
        if (prev.length > 0) {
          SubscriptionIcon({ name: sub.name, category: sub.category, dim: sub.status !== 'active',
            imageUri: customIconUri(this.filesDir, subscriptionIconFile(this.iconFiles, sub.id)),
            tileSize: 24, markSize: 14, palette: this.palette })
        }
        Text(sub.name).fontSize(body.size).fontWeight(FontWeight.Medium)
          .fontColor(sub.status === 'active' ? this.palette.textPrimary : this.palette.textSecondary)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (sub.status === 'active' && sub.decisionState !== 'keep') {
          StatusBadge({ label: decisionLabel(sub.decisionState), tone: decisionTone(sub.decisionState), palette: this.palette })
        }
      }.width('100%').margin({ top: 4 })
      Text(this.renewalText(sub, prev.length > 0))
        .fontSize(micro.size).fontFeature('tnum 1')
        .fontColor(prev.length > 0 && diffDays(this.today, sub.nextRenewalLocalDate) <= 3
          ? this.palette.statusWarning : this.palette.textMuted)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .layoutWeight(1).alignItems(HorizontalAlign.Start).padding(Spacing.cardPad)
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
    .shadow(cardShadow(this.palette))
    .stateStyles({ normal: { .scale({ x: 1, y: 1 }) }, pressed: { .scale({ x: 0.98, y: 0.98 }) } })
    .animation({ duration: 120, curve: Curve.EaseOut })
    .onClick(() => this.open(sub.id))
  }

  build() {
    Column() {
      List({ scroller: this.listScroller, space: 12 }) {
        // Keep the List full-height so its clip boundary stays above the seasonal art.
        ListItem() {
          Column({ space: Spacing.sectionGap }) {
            Stack({ alignContent: Alignment.TopStart }) {
              Row() {
                HeaderArt({ page: 'subs', season: this.season, palette: this.palette })
              }
              .width('100%')
              .height(0)
              .justifyContent(FlexAlign.End)
              .alignItems(VerticalAlign.Top)
              .offset({ x: 16, y: -14 })
              .hitTestBehavior(HitTestMode.None)

              Column({ space: 2 }) {
                Text(`${this.countFor('active')} 个活跃 · 共 ${this.countFor('all')} 个`)
                  .fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                Text('订阅')
                  .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
                  .fontColor(this.palette.textPrimary)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding({ left: 4, right: 4, top: 10, bottom: 4 })
            }
            .width('100%')
            .padding({ left: this.leftPad, right: this.rightPad })
            .clip(false)

            Column({ space: 12 }) {
              this.statsStrip()

            // Search and add share one row: the add button sits where the thumb already is (Claude 59b63fc)
            Row({ space: 8 }) {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(15).fontColor([this.palette.textMuted])
                TextInput({ placeholder: '搜索名称或备注', text: this.query })
                  .layoutWeight(1).height(42).padding(0)
                  .fontSize(body.size).fontColor(this.palette.textPrimary).placeholderColor(this.palette.textMuted)
                  .backgroundColor(Color.Transparent)
                  .onChange((v: string) => {
                    this.closeSwipes();
                    this.query = v;
                  })
                if (this.query.length > 0) {
                  SymbolGlyph($r('sys.symbol.xmark_circle_fill')).fontSize(15).fontColor([this.palette.textMuted])
                    .onClick(() => {
                      this.closeSwipes();
                      this.query = '';
                    })
                }
              }
              .layoutWeight(1).height(44).padding({ left: 12, right: 12 })
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })

              Stack({ alignContent: Alignment.Center }) {
                SymbolGlyph($r('sys.symbol.plus')).fontSize(20).fontColor([this.palette.accentOnPrimary])
              }
              .width(44).height(44).borderRadius(Radius.md)
              .backgroundColor(this.palette.accentPrimary)
              .visualEffect(pointLightVisualEffect(this.pointLight))
              .id('subs-add-btn')
              .accessibilityText('新增订阅')
              .onClick(() => {
                this.closeSwipes();
                this.openTemplatePicker();
              })
            }.width('100%').alignItems(VerticalAlign.Center)

            // Horizontal filter chips (status + divider + categories)
            Scroll() {
              Row({ space: 6 }) {
                ForEach(STATUS_FILTERS, (st: StatusFilter) => {
                  Row({ space: 4 }) {
                    Text(st === 'all' ? '全部' : statusLabel(st))
                      .fontSize(caption.size)
                      .fontColor(this.statusFilter === st ? this.palette.accentOnPrimary : this.palette.textSecondary)
                    Text(String(this.countFor(st)))
                      .fontSize(caption.size).fontFeature('tnum 1')
                      .fontColor(this.statusFilter === st ? this.palette.accentOnPrimary : this.palette.textMuted)
                      .opacity(0.75)
                  }
                  .height(32).padding({ left: 12, right: 12 })
                  .backgroundColor(this.statusFilter === st ? this.palette.accentPrimary : this.palette.bgSurface)
                  .border({ width: 1, color: this.statusFilter === st ? this.palette.accentPrimary : this.palette.borderDefault, radius: Radius.full })
                  .onClick(() => {
                    this.closeSwipes();
                    this.statusFilter = st;
                  })
                }, (st: StatusFilter) => `${st}:${this.statusFilter === st ? '1' : '0'}:${this.countFor(st)}`)

                if (this.categoriesList.length > 0) {
                  Divider().vertical(true).height(20).color(this.palette.borderDefault).margin({ left: 2, right: 2 })
                  ForEach(this.categoriesList, (cat: SubscriptionCategory) => {
                    Text(categoryLabel(cat))
                      .fontSize(caption.size)
                      .fontColor(this.categoryFilter === cat ? this.palette.accentOnPrimary : this.palette.textSecondary)
                      .height(32).padding({ left: 12, right: 12 })
                      .textAlign(TextAlign.Center)
                      .backgroundColor(this.categoryFilter === cat ? this.palette.accentPrimary : this.palette.bgSurface)
                      .border({ width: 1, color: this.categoryFilter === cat ? this.palette.accentPrimary : this.palette.borderDefault, radius: Radius.full })
                      .onClick(() => {
                        this.closeSwipes();
                        this.categoryFilter = this.categoryFilter === cat ? 'all' : cat;
                      })
                  }, (cat: SubscriptionCategory) => `${cat}:${this.categoryFilter === cat ? '1' : '0'}`)
                }
              }
            }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
            }.width('100%').padding({ left: this.leftPad, right: this.rightPad }).alignItems(HorizontalAlign.Start)
          }.width('100%').padding({ top: this.topPad }).alignItems(HorizontalAlign.Start).clip(false)
        }.clip(false)

        // Render each status section with native swipe actions in the bar layout.
        if (this.filteredList.length === 0) {
          ListItem() {
            Column({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.inbox')).fontSize(28).fontColor([this.palette.textMuted])
              Text(this.liveList.length === 0 ? '还没有订阅' : '没有匹配的订阅')
                .fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
              Text(this.liveList.length === 0
                ? '从常用 AI 服务模板开始，一键填好价格与退订入口。'
                : '换个关键词或筛选条件试试。')
                .fontSize(caption.size).fontColor(this.palette.textMuted).textAlign(TextAlign.Center)
              if (this.liveList.length === 0) {
                Button('＋ 从模板添加', { type: ButtonType.Normal })
                  .id('subs-empty-add-btn')
                  .height(38).fontSize(caption.size).fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
                  .borderRadius(Radius.md).margin({ top: 6 })
                  .onClick(() => this.openTemplatePicker())
              }
            }
            .width('100%').padding({ top: 36, bottom: 36, left: 20, right: 20 })
            .alignItems(HorizontalAlign.Center)
            .backgroundColor(this.palette.bgSurface)
            .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
            .shadow(cardShadow(this.palette))
          }.padding({ left: this.leftPad, right: this.rightPad })
        } else {
          ForEach(this.visibleGroups(), (st: SubscriptionStatus) => {
            ListItem() {
              Row({ space: 6 }) {
                Text(statusLabel(st))
                  .fontSize(micro.size).fontWeight(FontWeight.Medium).letterSpacing(0.6).fontColor(this.palette.textMuted)
                Text(String(this.groupItems(st).length))
                  .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
              }.width('100%').padding({ left: this.leftPad + 4, right: this.rightPad }).margin({ bottom: -6 })
            }

            if (this.listLayout === 'cards') {
              ForEach(this.cardPairs(st), (pair: Subscription[]) => {
                ListItem() {
                  Row({ space: 10 }) {
                    this.subCard(pair[0], this.termBySub.get(pair[0].id) ?? null, this.prevDateBySub.get(pair[0].id) ?? '')
                    if (pair.length > 1) {
                      this.subCard(pair[1], this.termBySub.get(pair[1].id) ?? null, this.prevDateBySub.get(pair[1].id) ?? '')
                    } else {
                      Blank().layoutWeight(1)
                    }
                  }.width('100%').alignItems(VerticalAlign.Top).padding({ left: this.leftPad, right: this.rightPad })
                }
              }, (pair: Subscription[]) => this.cardKey(pair))
            } else {
              ListItemGroup() {
                ForEach(this.groupItems(st), (sub: Subscription) => {
                  ListItem() {
                    this.subRow(sub)
                  }
                  .backgroundColor(this.palette.bgSurface)
                  .swipeAction({
                    end: {
                      builder: () => {
                        this.rowSwipeActions(sub);
                      }
                    },
                    edgeEffect: SwipeEdgeEffect.Spring
                  })
                }, (sub: Subscription) => `${this.subKey(sub)}:${this.terms.length}`)
              }
              .margin({ left: this.leftPad, right: this.rightPad })
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
              .clip(true)
              .shadow(cardShadow(this.palette))
              .divider({ strokeWidth: 0.6, color: this.palette.borderDefault, startMargin: 68, endMargin: 0 })
            }
          }, (st: SubscriptionStatus) => `${st}:${this.groupItems(st).length}`)
        }
        ListItem() {
          Column().height(Math.max(0, this.bottomPad - 12))
        }
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: Layout.fullWidthMax })
      .clip(false)
      .scrollBar(BarState.Off)
      .backToTop(true)
      .edgeEffect(this.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
    }.width('100%').height('100%').alignItems(HorizontalAlign.Center)
  }
}
