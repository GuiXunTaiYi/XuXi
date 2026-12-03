import { QuotaLayout } from '../core/layouts';
import { EDITION_NAME, STORE_OFFLINE } from '../core/edition';
import { MoneyAmount, WidgetCharge, WidgetLayout, WidgetQuota, WidgetSnapshot, WidgetStyle } from '../core/types';
import { addDays, diffDays, isValidLocalDate, parseLocalDate, weekdayIndex } from '../core/localDate';
import { currencyExponent, minorToDecimalString } from '../core/money';
import { localDateInZone, zonedParts } from '../core/timezone';
import { Season, seasonOf } from '../core/season';
import {
  Palette, LIGHT, Radius, WidgetSize, compact2x1, medium2x4, small2x2
} from '../theme/Tokens';

const RAMP: number[] = [1.0, 0.62, 0.42, 0.28, 0.18];
const WEEKDAY_CN: string[] = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAYS_FULL: string[] = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export interface WidgetStyleMeta {
  key: WidgetStyle;
  name: string;
  description: string;
}

export const WIDGET_STYLE_LIST: WidgetStyleMeta[] = [
  { key: 'countdown', name: '倒计时', description: '离下一次续费还剩几天和扣多少，圆环随时间收缩，扣款当天转为警示色；2×4 另列之后两笔。' },
  { key: 'timeline', name: '时间轴', description: '30 天刻度上的每一笔扣款，同日叠放，▲ 标出取消截止日。' },
  { key: 'ledger', name: '账本', description: '各订阅在 30 天扣款中的占比；缺汇率的金额单独标出，不混入。' },
  { key: 'calendar', name: '日历', description: '五周月历（2×1 为未来 7 天），圆点为扣款日，橙圈为取消截止日。' },
  { key: 'quota', name: '额度', description: '各套餐本周/本月还剩多少，最紧的排前面；照现在速度会提前用完的标橙，读数未知不显示旧数字。' },
  { key: 'summary', name: '摘要', description: '总额、下一笔与待决定数量。' }
];

export function emptySnapshot(): WidgetSnapshot {
  return {
    snapshotRev: 0, asOfUtc: '', displayZone: 'UTC', upcoming30dTotals: [],
    pendingDecisionsCount: 0, stale: false, upcomingCharges: [], missingCurrencies: []
  };
}

function fmtCompact(minor: number, currency: string): string {
  const decimal = minorToDecimalString(minor, currency);
  try {
    return new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency: currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 0,
      maximumFractionDigits: currencyExponent(currency)
    }).format(Number(decimal));
  } catch (_) {
    return currency + ' ' + decimal;
  }
}

function fmtShortDate(date: string, today: string): string {
  if (!isValidLocalDate(date)) return date;
  const p = parseLocalDate(date);
  const sameYear = isValidLocalDate(today) && parseLocalDate(today).year === p.year;
  return sameYear ? `${p.month}月${p.day}日` : `${p.year}年${p.month}月${p.day}日`;
}

function asOfText(snapshot: WidgetSnapshot, compact: boolean): string {
  if (!snapshot.asOfUtc) return '';
  const ms = Date.parse(snapshot.asOfUtc);
  if (!Number.isFinite(ms)) return snapshot.asOfUtc.slice(5, 16).replace('T', ' ');
  try {
    const p = zonedParts(ms, snapshot.displayZone);
    const hh = String(p.hour).padStart(2, '0');
    const mm = String(p.minute).padStart(2, '0');
    return `${compact ? '' : '截至 '}${p.month}月${p.day}日 ${hh}:${mm}`;
  } catch (_) {
    return `${compact ? '' : '截至 '}${snapshot.asOfUtc.slice(5, 16).replace('T', ' ')}`;
  }
}

interface HeadlineData {
  main: string;
  note: string;
}

interface SliceItem {
  name: string;
  minor: number;
}

interface LedgerSummary {
  slices: SliceItem[];
  unconverted: MoneyAmount[];
  total: number;
  currency: string;
}

interface NextRenewal {
  name: string;
  date: string;
  /** Days from the snapshot's display-zone day (charges in a snapshot are never in the past). */
  days: number;
  /** In the charge's own currency; empty for older snapshots without the charge list. */
  amount: string;
  /** Charges on that same day, this one included. */
  sameDay: number;
}

interface CalCell {
  date: string;
  day: number;
  past: boolean;
  isToday: boolean;
  isDeadline: boolean;
  hasCharge: boolean;
}

type WidgetIconKind = 'clock' | 'check' | 'refresh' | 'deadline';

@Component
export struct WidgetIcon {
  @Prop kind: WidgetIconKind = 'clock';
  @Prop tone: string = LIGHT.textMuted;
  @Prop iconSize: number = 9;

  private commands(): string {
    switch (this.kind) {
      case 'clock': return 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0 M12 6v6l4 2';
      case 'check': return 'M20 6L9 17l-5 -5';
      case 'refresh': return 'M21 12a9 9 0 1 1 -2.64 -6.36L21 8 M21 3v5h-5';
      case 'deadline': return 'M12 3l12 18H0Z';
    }
  }

  build() {
    Shape() {
      Path().commands(this.commands())
        .fill(this.kind === 'deadline' ? this.tone : Color.Transparent)
        .stroke(this.kind === 'deadline' ? Color.Transparent : this.tone)
        .strokeWidth('2px').strokeLineCap(LineCapStyle.Round).strokeLineJoin(LineJoinStyle.Round)
    }
    .viewPort({ x: 0, y: 0, width: '24px', height: '24px' })
    .width(this.iconSize).height(this.iconSize)
    .hitTestBehavior(HitTestMode.None)
    .accessibilityLevel('no')
  }
}

interface TimelinePoint {
  date: string;
  level: number;
  primary: boolean;
}

const TIMELINE_TICKS: number[] = new Array<number>(31).fill(0).map<number>((_value: number, index: number) => index);

// FormExtension draws these seasonal strokes with native shapes in the original 150×62 viewport.
function seasonalPath(season: Season): string {
  switch (season) {
    case 'spring':
      return 'M6 54C40 50 70 36 104 14 M52 44C56 36 62 32 70 31 M82 28C84 20 90 16 97 16 ' +
        'M65.5 31a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0 M93 16a4 4 0 1 0 8 0a4 4 0 1 0 -8 0 ' +
        'M36.5 48a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0 M118 22l6 4l6 -4 M130 36l4 3l4 -3';
    case 'summer':
      return 'M34 24a10 10 0 1 0 20 0a10 10 0 1 0 -20 0 M44 6v5m0 26v5 M26 24h5m26 0h5 ' +
        'M31 11l3.5 3.5 M54 34l3.5 3.5 M57 11l-3.5 3.5 M34 34l-3.5 3.5 ' +
        'M70 44c8 -6 16 -6 24 0s16 6 24 0s16 -6 24 0 M8 54c8 -6 16 -6 24 0s16 6 24 0s16 -6 24 0s16 6 24 0';
    case 'autumn':
      return 'M30 14C44 14 52 26 46 40C32 40 24 28 30 14Z M30 14l16 26 ' +
        'M86 28C96 26 104 34 100 46C90 48 82 40 86 28Z M86 28l14 18 ' +
        'M120 30C126 31 130 30 136 27 M112 16C120 18 126 16 134 12 M58 52C68 54 78 52 88 48';
    case 'winter':
      return 'M40 8L28 26h7L24 42h9L20 54h40L47 42h9L45 26h7Z M40 54v4 M6 58h138 ' +
        'M92 14v12 M86.8 17l10.4 6 M86.8 23l10.4 -6 M122 30v9 M118.1 32.25l7.8 4.5 M118.1 36.75l7.8 -4.5 ' +
        'M74 36v7 M71 37.75l6 3.5 M71 41.25l6 -3.5';
  }
}

@Component
export struct WidgetFace {
  @Prop snapshot: WidgetSnapshot = emptySnapshot();
  @Prop palette: Palette = LIGHT;
  @Prop layout: WidgetLayout = 'small';
  @Prop variant: WidgetStyle = 'summary';
  @Prop quotaLayout: QuotaLayout = 'bars';
  @Prop stale: boolean = false;
  @Prop empty: string = '';
  @Prop preview: boolean = false;
  @Prop reserveRefreshCorner: boolean = false;
  @Prop seasonOverride: string = '';

  private isStale(): boolean {
    return this.stale || this.snapshot.stale;
  }

  private snapToday(): string {
    if (!this.snapshot.asOfUtc) return '';
    return localDateInZone(this.snapshot.asOfUtc, this.snapshot.displayZone);
  }

  private charges(): WidgetCharge[] {
    return this.snapshot.upcomingCharges ?? [];
  }

  private missingSet(): Set<string> {
    if (this.snapshot.missingCurrencies !== undefined) {
      return new Set<string>(this.snapshot.missingCurrencies);
    }
    const set = new Set<string>();
    for (const c of this.charges()) {
      if (c.convertedMinor === null) set.add(c.currency);
    }
    return set;
  }

  private headline(): HeadlineData {
    const totals = this.snapshot.upcoming30dTotals;
    if (!totals || totals.length === 0) return { main: '—', note: '30 天内无扣款' };
    const conv = this.snapshot.convertedTotal;
    if (conv && conv.complete) {
      return { main: fmtCompact(conv.amountMinor, conv.currency), note: '' };
    }
    const missing = this.missingSet();
    if (conv && conv.amountMinor > 0 && missing.size > 0) {
      const rest = totals.filter((t) => missing.has(t.currency));
      return {
        main: fmtCompact(conv.amountMinor, conv.currency),
        note: `+ ${rest.map((t) => fmtCompact(t.amountMinor, t.currency)).join(' + ')} 未合计`
      };
    }
    const first = totals[0];
    const rest = totals.slice(1);
    return {
      main: fmtCompact(first.amountMinor, first.currency),
      note: rest.length > 0 ? `+ ${rest.map((t) => fmtCompact(t.amountMinor, t.currency)).join(' + ')} 未合计` : ''
    };
  }

  private ledgerInfo(): LedgerSummary {
    const currency = this.snapshot.convertedTotal?.currency ?? '';
    let slices: SliceItem[] = [];
    if (this.snapshot.composition !== undefined) {
      slices = this.snapshot.composition.map((c): SliceItem => ({ name: c.name, minor: c.convertedMinor }));
    } else {
      const by = new Map<string, number>();
      for (const c of this.charges()) {
        if (c.convertedMinor !== null) {
          by.set(c.name, (by.get(c.name) ?? 0) + c.convertedMinor);
        }
      }
      by.forEach((minor: number, name: string) => {
        slices.push({ name: name, minor: minor });
      });
      slices.sort((a, b) => b.minor - a.minor);
    }
    const missing = this.missingSet();
    const unconverted = (this.snapshot.upcoming30dTotals ?? []).filter((t) => missing.has(t.currency));
    const total = this.snapshot.convertedTotal?.amountMinor ?? slices.reduce((a, b) => a + b.minor, 0);
    return { slices: slices, unconverted: unconverted, total: total, currency: currency };
  }

  private groupedSlices(slices: SliceItem[]): SliceItem[] {
    const head = slices.slice(0, RAMP.length - 1);
    const tail = slices.slice(RAMP.length - 1).reduce((a, b) => a + b.minor, 0);
    return tail > 0 ? head.concat([{ name: '其他', minor: tail }]) : head;
  }


  private shellSize(): WidgetSize {
    return this.layout === 'compact' ? compact2x1 : this.layout === 'medium' ? medium2x4 : small2x2;
  }

  private refreshInset(): number {
    return this.reserveRefreshCorner ? 26 : 0;
  }

  private dataOpacity(): number {
    return this.isStale() ? 0.45 : 1;
  }

  /** The first charge in the snapshot (falls back to `nextDue*` when the list is absent). */
  private nextRenewal(): NextRenewal | null {
    const charges = this.charges();
    const first: WidgetCharge | undefined = charges.length > 0 ? charges[0] : undefined;
    const date = first?.localDate ?? this.snapshot.nextDueLocalDate ?? '';
    const today = this.snapToday();
    if (!date || !today) return null;
    return {
      name: first?.name ?? this.snapshot.nextDueName ?? '',
      date: date,
      days: Math.max(0, diffDays(today, date)),
      amount: first ? fmtCompact(first.amountMinor, first.currency) : '',
      sameDay: Math.max(1, charges.filter((c) => c.localDate === date).length)
    };
  }

  /** Calm by default: a renewal is routine. Only the day of the charge stands out. */
  private countdownTone(): string {
    const n = this.nextRenewal();
    if (!n) return this.palette.textMuted;
    return n.days === 0 ? this.palette.statusWarning : this.palette.textPrimary;
  }

  private renewalLine(): string {
    const n = this.nextRenewal();
    if (!n) return '30 天内无续费';
    const date = fmtShortDate(n.date, this.snapToday());
    return n.amount ? `${date} · ${n.amount}` : date;
  }

  /** "等 2 笔" when other charges land the same day (layouts without a list). */
  private sameDayText(): string {
    const n = this.nextRenewal();
    return n && n.sameDay > 1 ? `等 ${n.sameDay} 笔` : '';
  }

  /** The next two charges after it (same-day ones included), so nothing hides behind the ring. */
  private chargesAfterNext(): WidgetCharge[] {
    return this.charges().slice(1, 3);
  }

  private monthHeading(): string {
    const today = this.snapToday();
    if (!today) return '日历';
    const a = parseLocalDate(addDays(today, -weekdayIndex(today))).month;
    const b = parseLocalDate(addDays(today, 34 - weekdayIndex(today))).month;
    return a === b ? `${a}月` : `${a}月 – ${b}月`;
  }

  private calendarCells(start: string, today: string, count: number): CalCell[] {
    const chargeDates = new Set<string>(this.charges().map((c) => c.localDate));
    const decision = this.snapshot.nextDecision;
    const deadline = decision?.kind === 'cancel_by' ? decision.targetLocalDate : '';
    const cells: CalCell[] = [];
    for (let i = 0; i < count; i++) {
      const date = addDays(start, i);
      cells.push({
        date: date,
        day: parseLocalDate(date).day,
        past: date < today,
        isToday: date === today,
        isDeadline: date === deadline,
        hasCharge: chargeDates.has(date)
      });
    }
    return cells;
  }

  private fiveWeekRows(): CalCell[][] {
    const today = this.snapToday();
    if (!today) return [];
    const cells = this.calendarCells(addDays(today, -weekdayIndex(today)), today, 35);
    const rows: CalCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
    return rows;
  }

  private next7Days(): CalCell[] {
    const today = this.snapToday();
    return today ? this.calendarCells(today, today, 7) : [];
  }

  private next7DayChargeCount(): number {
    const today = this.snapToday();
    if (!today) return 0;
    const end = addDays(today, 6);
    return this.charges().filter((c) => c.localDate <= end).length;
  }

  private countdownStroke(): number {
    return this.layout === 'compact' ? 3 : this.layout === 'small' ? 5 : 6;
  }

  private countdownTicks(diameter: number): string {
    const center = diameter / 2;
    const outer = center - this.countdownStroke() - 2.5;
    const ticks: string[] = [];
    for (let i = 0; i < 30; i++) {
      const angle = Math.PI * 2 * i / 30 - Math.PI / 2;
      const inner = outer - (i % 7 === 0 ? 3.5 : 1.8);
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      ticks.push(`M${center + outer * dx} ${center + outer * dy} L${center + inner * dx} ${center + inner * dy}`);
    }
    return ticks.join(' ');
  }

  private countdownPercent(): number {
    const next = this.nextRenewal();
    return next ? Math.max(2, Math.min(100, next.days * 100 / 30)) : 0;
  }

  private timelineX(date: string): string {
    const days = diffDays(this.snapToday(), date);
    return `${100 * Math.max(0, Math.min(30, days)) / 30}%`;
  }

  private timelineDeadline(): string {
    const d = this.snapshot.nextDecision;
    return d && d.daysLeft >= 0 && d.daysLeft <= 30 ? d.targetLocalDate : '';
  }

  private timelinePoints(compact: boolean): TimelinePoint[] {
    const levels = new Map<string, number>();
    const points: TimelinePoint[] = [];
    for (const charge of this.charges()) {
      const level = levels.get(charge.localDate) ?? 0;
      if (!compact || level === 0) {
        points.push({ date: charge.localDate, level: level, primary: points.length === 0 });
      }
      levels.set(charge.localDate, level + 1);
    }
    return points;
  }

  private timelineLabel(): string {
    const first = this.charges()[0];
    return first ? `${fmtShortDate(first.localDate, this.snapToday())} ${first.name} · ${fmtCompact(first.amountMinor, first.currency)}` : '';
  }

  private compositionWidths(parts: SliceItem[]): number[] {
    // Reserve readable minimums in the design width. The row scales the resulting weights
    // to the actual form width and keeps the two-vp gap between consecutive slices.
    const shell = this.shellSize();
    const minimum = 3;
    let available = shell.width - 2 * shell.padX - 2 * (parts.length - 1);
    let weight = parts.reduce((sum, part) => sum + part.minor, 0);
    const widths = parts.map(() => 0);
    for (let pass = 0; pass < parts.length && weight > 0; pass++) {
      const frozen = parts.findIndex((part, i) => widths[i] === 0 && part.minor / weight * available < minimum);
      if (frozen < 0) break;
      widths[frozen] = minimum;
      available -= minimum;
      weight -= parts[frozen].minor;
    }
    return parts.map((part, index) => widths[index] || (weight > 0 ? part.minor / weight * available : minimum));
  }

  private sketchWidth(): number {
    if (this.variant === 'summary') return this.layout === 'small' ? 60 : this.layout === 'medium' ? 66 : 0;
    return this.variant === 'countdown' && this.layout === 'medium' ? 60 : 0;
  }

  private sketchSeason(): Season {
    const override = this.seasonOverride;
    if (this.preview && (override === 'spring' || override === 'summer' || override === 'autumn' || override === 'winter')) {
      return override;
    }
    const today = this.snapToday();
    return today ? seasonOf(today, this.snapshot.displayZone) : 'winter';
  }

  @Builder
  sketchLayer() {
    Row() {
      Shape() {
        Path().commands(seasonalPath(this.sketchSeason())).fill(Color.Transparent)
          .stroke(this.palette.textMuted).strokeWidth('1.5px')
          .strokeLineCap(LineCapStyle.Round).strokeLineJoin(LineJoinStyle.Round)
      }
      .viewPort({ x: 0, y: 0, width: '150px', height: '62px' })
      .width(this.sketchWidth()).height(this.sketchWidth() * 62 / 150)
      .opacity(this.isStale() ? 0.15 : 0.35)
      .hitTestBehavior(HitTestMode.None)
    }
    .width('100%').height('100%')
    .justifyContent(this.variant === 'summary' && this.layout === 'medium' ? FlexAlign.Start : FlexAlign.End)
    .alignItems(VerticalAlign.Bottom)
    .padding({
      left: this.variant === 'summary' && this.layout === 'medium' ? 132 : 0,
      right: this.variant === 'countdown' ? 14 : this.layout === 'small' ? 12 : 0,
      bottom: this.variant === 'countdown' ? 12 : this.layout === 'small' ? 48 : 14
    })
    .hitTestBehavior(HitTestMode.None)
  }

  @Builder
  stalePill() {
    Text('已过期')
      .height(this.layout === 'compact' ? 12 : 14).fontSize(9)
      .lineHeight(this.layout === 'compact' ? 12 : 14).fontWeight(600)
      .fontColor(this.palette.statusWarning).backgroundColor(this.palette.statusWarningBg)
      .padding({ left: 6, right: 6 }).borderRadius(Radius.full)
      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
  }

  @Builder
  eyebrow(label: string) {
    Row({ space: this.layout === 'compact' ? 4 : 8 }) {
      Text(label).fontSize(this.layout === 'compact' ? 9 : 10)
        .lineHeight(this.layout === 'compact' ? 12 : 14).fontWeight(600)
        .fontColor(this.palette.textSecondary).letterSpacing(0.4)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
      if (this.isStale()) {
        this.stalePill()
      }
    }.width('100%').height(this.layout === 'compact' ? 12 : 14)
  }

  @Builder
  asOfRow(compact: boolean, inset: number = 0) {
    Row({ space: 4 }) {
      WidgetIcon({ kind: 'clock', tone: this.isStale() ? this.palette.statusWarning : this.palette.textMuted })
      Text(asOfText(this.snapshot, compact))
        .fontSize(9.5).lineHeight(12).fontFeature('tnum 1')
        .fontColor(this.isStale() ? this.palette.statusWarning : this.palette.textMuted)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.height(12).padding({ right: inset })
  }

  @Builder
  countdownRing(diameter: number) {
    Stack({ alignContent: Alignment.Center }) {
      Progress({ value: this.countdownPercent(), total: 100, type: ProgressType.Ring })
        .width(diameter).height(diameter).style({ strokeWidth: this.countdownStroke(), shadow: false })
        .color(this.countdownTone()).backgroundColor(this.palette.bgSubtle).accessibilityLevel('no')
      Shape() {
        Path().commands(this.countdownTicks(diameter)).fill(Color.Transparent)
          .stroke(this.palette.borderStrong).strokeWidth('0.8px')
      }
      .viewPort({ x: 0, y: 0, width: `${diameter}px`, height: `${diameter}px` })
      .width(diameter).height(diameter)
      .hitTestBehavior(HitTestMode.None)

      if (this.nextRenewal() === null) {
        Text('—')
          .fontSize(diameter > 90 ? 34 : diameter > 60 ? 26 : 16)
          .lineHeight(diameter > 90 ? 34 : diameter > 60 ? 26 : 18)
          .fontWeight(700).fontColor(this.palette.textMuted).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      } else {
        Column({ space: diameter > 60 ? 2 : 0 }) {
          if (this.nextRenewal()?.days === 0) {
            Text('今天')
              .fontSize(diameter > 90 ? 22 : diameter > 60 ? 17 : 12)
              .lineHeight(diameter > 90 ? 22 : diameter > 60 ? 17 : 12)
              .letterSpacing(-0.025 * (diameter > 90 ? 22 : diameter > 60 ? 17 : 12))
              .fontWeight(700).fontColor(this.countdownTone())
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          } else {
            Text(String(this.nextRenewal()?.days ?? 0))
              .fontSize(diameter > 90 ? 34 : diameter > 60 ? 26 : 16)
              .lineHeight(diameter > 90 ? 34 : diameter > 60 ? 26 : 18)
              .letterSpacing(-0.025 * (diameter > 90 ? 34 : diameter > 60 ? 26 : 16))
              .fontWeight(700).fontColor(this.countdownTone()).fontFeature('tnum 1')
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          Text(this.nextRenewal()?.days === 0 ? '扣款' : '天')
            .fontSize(diameter > 60 ? 9.5 : 8).lineHeight(diameter > 60 ? 12 : 10)
            .fontWeight(500).fontColor(this.palette.textMuted)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
    }.width(diameter).height(diameter).opacity(this.dataOpacity())
  }

  @Builder
  nextChargeLine() {
    if (this.snapshot.nextDueLocalDate) {
      Row({ space: 3 }) {
        Text(fmtShortDate(this.snapshot.nextDueLocalDate, this.snapToday()))
          .fontSize(11).lineHeight(16).fontWeight(500).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.snapshot.nextDueName ?? '')
          .fontSize(11).lineHeight(16).fontColor(this.palette.textSecondary).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%')
    } else {
      Text('暂无续费').fontSize(11).lineHeight(16).fontColor(this.palette.textMuted)
    }
  }

  private compactNextCharge(): string {
    const date = this.snapshot.nextDueLocalDate;
    if (!date) return '暂无续费';
    const name = this.snapshot.nextDueName;
    return `下一笔 ${fmtShortDate(date, this.snapToday())}${name ? ' · ' + name : ''}`;
  }

  @Builder
  summaryCompact() {
    Column() {
      Row({ space: 4 }) {
        Text('30 天预计').fontSize(9).lineHeight(12).fontWeight(600)
          .fontColor(this.palette.textSecondary).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.isStale()) {
          this.stalePill()
        } else if (this.snapshot.pendingDecisionsCount > 0) {
          Text(`${this.snapshot.pendingDecisionsCount} 项待决定`)
            .fontSize(9).lineHeight(12).fontWeight(600).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.width('100%').height(12)

      Text(this.headline().main)
        .width('100%').height(20).fontSize(18).lineHeight(20).fontWeight(700)
        .letterSpacing(-0.5).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).opacity(this.dataOpacity())

      Text(this.headline().note || this.compactNextCharge())
        .width('100%').height(12).fontSize(9).lineHeight(12).fontFeature('tnum 1')
        .fontColor(this.headline().note ? this.palette.statusWarning : this.palette.textSecondary)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
  }

  @Builder
  summarySmall() {
    Column() {
      Row({ space: 8 }) {
        Text('30 天预计').fontSize(11).lineHeight(20).fontWeight(600).fontColor(this.palette.textPrimary).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.isStale()) {
          this.stalePill()
        } else if (this.snapshot.pendingDecisionsCount > 0) {
          Text(String(this.snapshot.pendingDecisionsCount))
            .fontSize(10).lineHeight(18).height(18).fontWeight(600).fontColor(this.palette.statusWarning)
            .fontFeature('tnum 1').textAlign(TextAlign.Center).constraintSize({ minWidth: 18 })
            .padding({ left: 4, right: 4 }).backgroundColor(this.palette.statusWarningBg).borderRadius(Radius.full)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.width('100%').height(20)

      Column() {
        Text(this.headline().main)
          .fontSize(24).lineHeight(28).fontWeight(700).letterSpacing(-0.6).fontColor(this.palette.textPrimary)
          .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.headline().note.length > 0) {
          Text(this.headline().note)
            .fontSize(10).lineHeight(12).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.alignItems(HorizontalAlign.Start).opacity(this.dataOpacity())

      Column({ space: 4 }) {
        this.nextChargeLine()
        this.asOfRow(false, this.refreshInset())
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  summaryMedium() {
    Row() {
      Column() {
        Row({ space: 8 }) {
          Text('未来 30 天预计扣款').fontSize(11).lineHeight(20).fontWeight(600).fontColor(this.palette.textPrimary)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.isStale()) {
            this.stalePill()
          }
        }.width('100%').height(20)

        Column() {
          Text(this.headline().main)
            .fontSize(26).lineHeight(32).fontWeight(700).letterSpacing(-0.65).fontColor(this.palette.textPrimary)
            .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.headline().note.length > 0) {
            Text(this.headline().note)
              .fontSize(10).lineHeight(20).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          } else if (this.snapshot.convertedTotal?.complete) {
            Text('已按手动汇率折算').fontSize(10).lineHeight(20).fontColor(this.palette.textMuted)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.alignItems(HorizontalAlign.Start).opacity(this.dataOpacity())

        this.asOfRow(false)
      }.layoutWeight(1).height('100%').justifyContent(FlexAlign.SpaceBetween)
        .alignItems(HorizontalAlign.Start).padding({ right: 12 })

      Column() {
        Column() {
          Text('下一笔').fontSize(10).lineHeight(20).fontColor(this.palette.textMuted)
          if (this.snapshot.nextDueLocalDate) {
            Text(fmtShortDate(this.snapshot.nextDueLocalDate, this.snapToday()))
              .fontSize(15).lineHeight(20).fontWeight(600).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.snapshot.nextDueName ?? '')
              .fontSize(11).lineHeight(20).fontColor(this.palette.textSecondary)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          } else {
            Text('暂无').fontSize(11).lineHeight(20).fontColor(this.palette.textMuted)
          }
        }.width('100%').alignItems(HorizontalAlign.Start)

        Column() {
          Text('待决定').fontSize(10).lineHeight(20).fontColor(this.palette.textMuted)
          Text(`${this.snapshot.pendingDecisionsCount} 项`)
            .fontSize(15).lineHeight(20).fontWeight(600).fontFeature('tnum 1')
            .fontColor(this.snapshot.pendingDecisionsCount > 0 ? this.palette.statusWarning : this.palette.textPrimary)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ right: this.refreshInset() })
      }.width(132).height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
        .border({ width: { left: 1 }, color: this.palette.borderDefault }).padding({ left: 12 })
    }.width('100%').height('100%')
  }

  @Builder
  countdownCompact() {
    Column() {
      Row({ space: 8 }) {
        this.countdownRing(42)
        Column({ space: 1 }) {
          this.eyebrow('下一次续费')
          this.renewalName(12, 16, false)
          Text(this.renewalLine())
            .width('100%').height(12).fontSize(9).lineHeight(12)
            .fontColor(this.palette.textSecondary).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).height(42).justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
      }.width('100%').height(42).alignItems(VerticalAlign.Center)
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }

  /** The renewal's name, with "等 N 笔" kept visible when the name is truncated. */
  @Builder
  renewalName(size: number, lineHeight: number, centered: boolean) {
    Row({ space: 4 }) {
      Text(this.nextRenewal()?.name ?? '暂无续费')
        .fontSize(size).lineHeight(lineHeight).fontWeight(600).fontColor(this.palette.textPrimary)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
      if (this.sameDayText().length > 0) {
        Text(this.sameDayText())
          .fontSize(10).lineHeight(lineHeight).fontWeight(500).fontColor(this.palette.textMuted)
            .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(0)
      }
    }.width('100%').height(lineHeight).justifyContent(centered ? FlexAlign.Center : FlexAlign.Start).opacity(this.dataOpacity())
  }

  @Builder
  countdownSmall() {
    Column() {
      this.eyebrow('下一次续费')
      this.countdownRing(64)
      Column({ space: 2 }) {
        this.renewalName(12, 16, true)
        Text(this.renewalLine())
          .fontSize(10).lineHeight(12).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').alignItems(HorizontalAlign.Center).opacity(this.dataOpacity())
      this.asOfRow(true)
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Center)
  }

  @Builder
  countdownMedium() {
    Row({ space: 16 }) {
      this.countdownRing(112)
      Column() {
        this.eyebrow('下一次续费')
        Column() {
          Text(this.nextRenewal()?.name ?? '暂无续费')
            .fontSize(18).lineHeight(24).fontWeight(600).letterSpacing(-0.45).fontColor(this.palette.textPrimary)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.renewalLine())
            .fontSize(12).lineHeight(16).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.alignItems(HorizontalAlign.Start).opacity(this.dataOpacity())
        if (this.chargesAfterNext().length > 0) {
          Column({ space: 3 }) {
            ForEach(this.chargesAfterNext(), (c: WidgetCharge) => {
              Row({ space: 8 }) {
                Text(fmtShortDate(c.localDate, this.snapToday()))
                  .width(44).fontSize(10.5).lineHeight(13).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(c.name).fontSize(10.5).lineHeight(13).fontColor(this.palette.textSecondary).layoutWeight(1)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(fmtCompact(c.amountMinor, c.currency))
                  .fontSize(10.5).lineHeight(13).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
                  .maxLines(1)
              }.width('100%')
            }, (c: WidgetCharge, idx: number) => `${idx}:${c.name}:${c.localDate}:${c.amountMinor}:${c.currency}`)
          }.width('100%').opacity(this.dataOpacity())
        }
        this.asOfRow(false, this.refreshInset())
      }.layoutWeight(1).height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  timelinePoint(point: TimelinePoint, diameter: number, y: number) {
    Circle().width(diameter).height(diameter)
      .fill(point.primary ? this.palette.textPrimary : this.palette.bgSurface)
      .stroke(point.primary ? Color.Transparent : this.palette.textSecondary).strokeWidth(1)
      .position({ x: this.timelineX(point.date), y: y })
      .offset({ x: -diameter / 2, y: -diameter / 2 })
  }

  @Builder
  timelinePlot(compact: boolean, axisY: number) {
    if (this.snapToday()) {
      Column() {
        Stack({ alignContent: Alignment.TopStart }) {
          Row().width('100%').height(1).backgroundColor(this.palette.borderStrong)
            .position({ x: 0, y: axisY })
          Row().width(1.5).height(compact ? 10 : 20).backgroundColor(this.palette.textPrimary)
            .position({ x: 0, y: axisY - (compact ? 5 : 12) })
          if (!compact) {
            ForEach(TIMELINE_TICKS, (day: number) => {
              Row().width(0.8).height((weekdayIndex(this.snapToday()) + day) % 7 === 0 ? 6 : 3)
                .backgroundColor(this.palette.borderStrong)
                .position({ x: `${100 * day / 30}%`, y: axisY })
            }, (day: number) => String(day))
          }

          ForEach(this.timelinePoints(compact), (point: TimelinePoint) => {
            this.timelinePoint(point, compact ? (point.primary ? 6 : 5) : (point.primary ? 8 : 6.4),
              compact ? axisY : axisY - 7 - 9 * point.level)
          }, (point: TimelinePoint) => `${point.date}:${point.level}:${point.primary}`)

          if (this.timelineDeadline()) {
            Stack() {
              WidgetIcon({ kind: 'deadline', iconSize: compact ? 5 : 8, tone: this.palette.statusWarning })
            }.width(compact ? 5 : 8).height(compact ? 5 : 8)
              .position({ x: this.timelineX(this.timelineDeadline()), y: axisY + (compact ? 2 : 7) })
              .offset({ x: compact ? -2.5 : -4 })
          }

          if (!compact) {
            if (this.charges().length > 0) {
              Text(this.timelineLabel()).width('100%').fontSize(10.5).lineHeight(13).fontWeight(600)
                .fontColor(this.palette.textPrimary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                .position({ x: 0, y: axisY - 26 - 9 * Math.max(0, this.timelinePoints(false)
                  .filter((point) => point.date === this.charges()[0].localDate).length - 1) })
            }
            Row() {
              Text('今天').layoutWeight(1).fontSize(9.5).fontColor(this.palette.textMuted)
              Text(fmtShortDate(addDays(this.snapToday(), 15), this.snapToday()))
                .layoutWeight(1).textAlign(TextAlign.Center).fontSize(9.5).fontColor(this.palette.textMuted)
              Text(fmtShortDate(addDays(this.snapToday(), 30), this.snapToday()))
                .layoutWeight(1).textAlign(TextAlign.End).fontSize(9.5).fontColor(this.palette.textMuted)
            }.width('100%').position({ x: 0, y: axisY + 11 })
          }
        }.width('100%').height('100%').clip(false)
      }.width('100%').height('100%').padding({ left: 4, right: 4 }).clip(false)
    }
  }

  @Builder
  timelineAmount(compact: boolean) {
    Row({ space: compact ? 6 : 4 }) {
      Text(this.headline().main)
        .fontSize(compact ? 14 : 13).lineHeight(compact ? 18 : 14).fontWeight(compact ? 700 : 600)
        .letterSpacing(compact ? -0.4 : 0).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.headline().note.length > 0) {
        Text(this.headline().note).fontSize(9.5).lineHeight(compact ? 18 : 14).fontColor(this.palette.statusWarning)
          .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
      }
    }.height(compact ? 18 : 14).opacity(this.dataOpacity())
  }

  @Builder
  timelineCompact() {
    Column({ space: 1 }) {
      this.eyebrow('未来 30 天')
      this.timelineAmount(true)
      Stack({ alignContent: Alignment.TopStart }) {
        this.timelinePlot(true, 5)
      }.width('100%').height(12).clip(true).opacity(this.dataOpacity())
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
  }

  @Builder
  timelineSmall() {
    Column() {
      this.eyebrow('接下来')
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.charges().length > 1) {
          Column() {
            Row().width(1).layoutWeight(1).backgroundColor(this.palette.borderStrong)
          }.width(4).height('100%').alignItems(HorizontalAlign.End).padding({ top: 12, bottom: 18 })
        }
        Column({ space: 6 }) {
          if (this.charges().length === 0) {
            Text('30 天内无扣款').fontSize(11).lineHeight(16).fontColor(this.palette.textMuted)
          }
          ForEach(this.charges().slice(0, 3), (c: WidgetCharge, idx: number) => {
            Stack({ alignContent: Alignment.TopStart }) {
              Row().width(7).height(7).borderRadius(3.5)
                .backgroundColor(idx === 0 ? this.palette.textPrimary : this.palette.bgSurface)
                .border({ width: 1, color: idx === 0 ? this.palette.textPrimary : this.palette.textMuted, radius: 3.5 })
                .position({ x: 0, y: 4 })
              Column() {
                Row({ space: 6 }) {
                  Text(fmtShortDate(c.localDate, this.snapToday()))
                    .fontSize(10).lineHeight(14).fontWeight(600).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(fmtCompact(c.amountMinor, c.currency))
                    .fontSize(10).lineHeight(14).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
                    .textAlign(TextAlign.End).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%')
                Text(c.name).fontSize(10.5).lineHeight(13).fontColor(this.palette.textSecondary)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14 })
            }.width('100%').height(27)
          }, (c: WidgetCharge, idx: number) => `${c.name}-${c.localDate}-${c.amountMinor}-${c.currency}-${idx}`)
        }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).opacity(this.dataOpacity())
      this.asOfRow(true, this.refreshInset())
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  timelineMedium() {
    Column() {
      Row({ space: 8 }) {
        Column() {
          this.eyebrow('未来 30 天')
        }.constraintSize({ maxWidth: 120 })
        Column() {
          this.timelineAmount(false)
        }.layoutWeight(1).alignItems(HorizontalAlign.End)
      }.width('100%').height(14)

      Stack({ alignContent: Alignment.TopStart }) {
        this.timelinePlot(false, 44)
      }.width('100%').height(72).clip(false).opacity(this.dataOpacity())

      Row({ space: 8 }) {
        this.asOfRow(false)
        Row({ space: 3 }) {
          Text(`${this.charges().length} 笔${this.timelineDeadline() ? ' ·' : ''}`)
            .fontSize(9.5).lineHeight(12).fontColor(this.palette.textMuted).fontFeature('tnum 1')
          if (this.timelineDeadline()) {
            WidgetIcon({ kind: 'deadline', iconSize: 7, tone: this.palette.textMuted })
            Text('取消截止').fontSize(9.5).lineHeight(12).fontColor(this.palette.textMuted)
          }
        }
      }.width('100%').justifyContent(FlexAlign.SpaceBetween).padding({ right: this.refreshInset() })
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  compositionBar(height: number) {
    if (this.ledgerInfo().total <= 0 || this.ledgerInfo().slices.length === 0) {
      Row().width('100%').height(height).borderRadius(height / 2).backgroundColor(this.palette.bgSubtle)
    } else {
      Row({ space: 2 }) {
        ForEach(this.compositionWidths(this.groupedSlices(this.ledgerInfo().slices)), (width: number, index: number) => {
          Row().height(height).layoutWeight(width).backgroundColor(this.palette.textPrimary).opacity(RAMP[index])
        }, (width: number, index: number) => `${index}:${width}`)
      }.width('100%').height(height).borderRadius(height / 2).clip(true)
    }
  }

  @Builder
  legendRow(slice: SliceItem, idx: number, currency: string) {
    Row({ space: 6 }) {
      Row().width(7).height(7).borderRadius(2).backgroundColor(this.palette.textPrimary).opacity(RAMP[idx])
      Text(slice.name).fontSize(10.5).lineHeight(14).fontColor(this.palette.textSecondary)
        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(fmtCompact(slice.minor, currency))
        .fontSize(10.5).lineHeight(14).fontWeight(500).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width('100%').height(14)
  }

  private ledgerAmount(): string {
    const info = this.ledgerInfo();
    if (!info.currency || (info.unconverted.length > 0 && info.total === 0 && info.slices.length === 0)) return '—';
    return fmtCompact(info.total, info.currency);
  }

  private unconvertedText(separator: string): string {
    return this.ledgerInfo().unconverted.map((t) => fmtCompact(t.amountMinor, t.currency)).join(separator);
  }

  @Builder
  ledgerCompact() {
    Column({ space: 2 }) {
      this.eyebrow('30 天构成')
      Row({ space: 8 }) {
        Text(this.ledgerAmount())
          .fontSize(15).lineHeight(18).fontWeight(700).letterSpacing(-0.4).fontColor(this.palette.textPrimary)
          .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
        if (this.ledgerInfo().unconverted.length > 0) {
          Text(`+${this.unconvertedText(' + ')} 未计入`)
            .fontSize(9).lineHeight(18).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).textAlign(TextAlign.End)
        } else if (this.ledgerInfo().slices.length > 0) {
          Text(`${this.ledgerInfo().slices[0].name} 最多`).fontSize(9).lineHeight(18).fontColor(this.palette.textMuted)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1).textAlign(TextAlign.End)
        }
      }.width('100%').height(18).alignItems(VerticalAlign.Center).opacity(this.dataOpacity())

      Column() {
        this.compositionBar(4)
      }.width('100%').opacity(this.dataOpacity())
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
  }

  @Builder
  ledgerSmall() {
    Column() {
      this.eyebrow('30 天构成')
      Column({ space: 8 }) {
        Text(this.ledgerAmount())
          .fontSize(22).lineHeight(28).fontWeight(700).letterSpacing(-0.55).fontColor(this.palette.textPrimary)
          .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        this.compositionBar(8)
        if (this.ledgerInfo().currency) {
          Column({ space: 2 }) {
            ForEach(this.ledgerInfo().slices.slice(0, 2), (slice: SliceItem, idx: number) => {
              this.legendRow(slice, idx, this.ledgerInfo().currency)
            }, (slice: SliceItem, idx: number) => `${slice.name}:${slice.minor}:${idx}`)
          }.width('100%')
        }
      }.width('100%').alignItems(HorizontalAlign.Start).opacity(this.dataOpacity())

      if (this.ledgerInfo().unconverted.length > 0) {
        Text(`${this.unconvertedText(' + ')} 缺汇率，未计入`)
          .fontSize(9.5).lineHeight(12).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).padding({ right: this.refreshInset() })
      } else {
        this.asOfRow(true, this.refreshInset())
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  ledgerLegendPair(start: number) {
    Row({ space: 16 }) {
      Column() {
        this.legendRow(this.ledgerInfo().slices[start], start, this.ledgerInfo().currency)
      }.layoutWeight(1)
      Column() {
        if (this.ledgerInfo().slices.length > start + 1) {
          this.legendRow(this.ledgerInfo().slices[start + 1], start + 1, this.ledgerInfo().currency)
        }
      }.layoutWeight(1)
    }.width('100%').height(14)
  }

  @Builder
  ledgerMedium() {
    Column() {
      Row({ space: 12 }) {
        Column({ space: 4 }) {
          this.eyebrow('未来 30 天构成')
          Text(this.ledgerAmount())
            .fontSize(24).lineHeight(28).fontWeight(700).letterSpacing(-0.6).fontColor(this.palette.textPrimary)
            .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).opacity(this.dataOpacity())
        }.constraintSize({ maxWidth: 152 }).alignItems(HorizontalAlign.Start)

        if (this.ledgerInfo().unconverted.length > 0) {
          Text(`另 ${this.unconvertedText(' ')} 未折算`)
            .fontSize(9.5).lineHeight(14).fontColor(this.palette.statusWarning).fontFeature('tnum 1')
            .padding({ left: 6, right: 6, top: 2, bottom: 2 }).backgroundColor(this.palette.statusWarningBg)
            .borderRadius(6).margin({ top: 18 }).constraintSize({ maxWidth: 150 })
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }.width('100%').alignItems(VerticalAlign.Top).justifyContent(FlexAlign.SpaceBetween)

      Column({ space: 8 }) {
        this.compositionBar(10)
        if (this.ledgerInfo().currency && this.ledgerInfo().slices.length > 0) {
          Column({ space: 2 }) {
            this.ledgerLegendPair(0)
            if (this.ledgerInfo().slices.length > 2) {
              this.ledgerLegendPair(2)
            }
          }.width('100%')
        }
      }.width('100%').opacity(this.dataOpacity())

      this.asOfRow(false)
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  calendarDayCell(cell: CalCell) {
    Stack({ alignContent: Alignment.Center }) {
      if (cell.isDeadline && !cell.isToday) {
        Row().width(17).height(17)
          .border({ width: 1, color: this.palette.statusWarning, radius: Radius.full })
          .position({ x: -1, y: -1 })
      }
      Text(String(cell.day))
        .width('100%').height('100%').textAlign(TextAlign.Center)
        .fontSize(9).lineHeight(15).fontFeature('tnum 1')
        .fontWeight(cell.isToday ? 600 : cell.day === 1 ? 700 : 400)
        .fontColor(cell.isToday ? this.palette.bgSurface : cell.past ? this.palette.textMuted : this.palette.textPrimary)
        .backgroundColor(cell.isToday ? this.palette.textPrimary : Color.Transparent)
        .borderRadius(Radius.full)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width(15).height(15).clip(false).opacity(cell.past ? 0.5 : 1)
    Row().width(3).height(3).borderRadius(1.5)
      .backgroundColor(!cell.hasCharge ? Color.Transparent : cell.isDeadline ? this.palette.statusWarning : this.palette.textPrimary)
  }

  @Builder
  compactCalendarDate(cell: CalCell) {
    Stack({ alignContent: Alignment.Center }) {
      if (cell.isDeadline) {
        Circle().width(18).height(18).fill(Color.Transparent)
          .stroke(this.palette.statusWarning).strokeWidth(1)
      }
      Text(String(cell.day)).width(16).height(16).fontSize(9).lineHeight(12).textAlign(TextAlign.Center)
        .fontFeature('tnum 1').fontWeight(cell.isToday ? 600 : 400)
        .fontColor(cell.isToday ? this.palette.bgSurface : cell.past ? this.palette.textMuted : this.palette.textPrimary)
        .backgroundColor(cell.isToday ? this.palette.textPrimary : Color.Transparent).borderRadius(Radius.full)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      if (cell.hasCharge) {
        Circle().width(2).height(2)
          .fill(cell.isToday ? this.palette.bgSurface : cell.isDeadline ? this.palette.statusWarning : this.palette.textPrimary)
          .position({ x: 8, y: 15 })
      }
    }.width(18).height(18).opacity(cell.past ? 0.5 : 1)
  }

  @Builder
  monthGrid() {
    Column() {
      Row() {
        ForEach(WEEKDAY_CN, (day: string) => {
          Text(day).width(20).height(12).fontSize(8.5).lineHeight(12).fontColor(this.palette.textMuted)
            .textAlign(TextAlign.Center)
        }, (day: string) => day)
      }.width(140)
      ForEach(this.fiveWeekRows(), (week: CalCell[], idx: number) => {
        Row() {
          ForEach(week, (cell: CalCell) => {
            Column({ space: 1 }) {
              this.calendarDayCell(cell)
            }.width(20).height(19).alignItems(HorizontalAlign.Center)
          }, (cell: CalCell) => `${cell.date}:${cell.isToday}:${cell.past}:${cell.isDeadline}:${cell.hasCharge}`)
        }.width(140).height(19)
      }, (week: CalCell[], idx: number) =>
        `${idx}:${week.map((c) => `${c.date}:${c.isToday}:${c.past}:${c.isDeadline}:${c.hasCharge}`).join(',')}`)
    }.width(140).height(107).opacity(this.dataOpacity())
  }

  @Builder
  calendarCompact() {
    Column({ space: 2 }) {
      this.eyebrow(this.next7DayChargeCount() > 0
        ? `7 天内 ${this.next7DayChargeCount()} 笔扣款` : '7 天内无扣款')
      Row() {
        ForEach(this.next7Days(), (cell: CalCell) => {
          Column({ space: 2 }) {
            Text(WEEKDAY_CN[weekdayIndex(cell.date)])
              .height(10).fontSize(9).lineHeight(10).fontColor(this.palette.textMuted)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            this.compactCalendarDate(cell)
          }.layoutWeight(1).height(30).alignItems(HorizontalAlign.Center)
        }, (cell: CalCell) => `${cell.date}:${cell.isToday}:${cell.isDeadline}:${cell.hasCharge}`)
      }.width('100%').height(30).opacity(this.dataOpacity())
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
  }

  @Builder
  calendarSmall() {
    Column() {
      this.eyebrow(this.monthHeading())
      this.monthGrid()
      this.asOfRow(true, this.refreshInset())
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  calendarMedium() {
    Row({ space: 16 }) {
      Column() {
        this.eyebrow(this.monthHeading())
        this.monthGrid()
      }.width(140).height('100%').justifyContent(FlexAlign.SpaceBetween)

      Column() {
        Text('即将扣款').fontSize(10).lineHeight(14).fontWeight(600).letterSpacing(0.4).fontColor(this.palette.textSecondary)
        Column({ space: 4 }) {
          if (this.charges().length === 0) {
            Text('30 天内无扣款').fontSize(11).lineHeight(16).fontColor(this.palette.textMuted)
          }
          ForEach(this.charges().slice(0, 5), (c: WidgetCharge, idx: number) => {
            Row({ space: 8 }) {
              Text(fmtShortDate(c.localDate, this.snapToday()))
                .width(46).fontSize(10.5).lineHeight(14).fontWeight(600).fontColor(this.palette.textPrimary)
                .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(c.name).fontSize(10.5).lineHeight(14).fontColor(this.palette.textSecondary).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(fmtCompact(c.amountMinor, c.currency))
                .fontSize(10.5).lineHeight(14).textAlign(TextAlign.End).fontColor(this.palette.textPrimary)
                .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.width('100%').height(14)
          }, (c: WidgetCharge, idx: number) => `${c.name}-${c.localDate}-${c.amountMinor}-${c.currency}-${idx}`)
        }.width('100%').alignItems(HorizontalAlign.Start).opacity(this.dataOpacity())
        this.asOfRow(false, this.refreshInset())
      }.layoutWeight(1).height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
        .border({ width: { left: 1 }, color: this.palette.borderDefault }).padding({ left: 16 })
    }.width('100%').height('100%')
  }
  private quotas(): WidgetQuota[] {
    return this.snapshot.quotas ?? [];
  }

  private quotaPct(q: WidgetQuota): string {
    return q.remainingFraction === null ? '—' : `${Math.round(q.remainingFraction * 100)}%`;
  }

  private quotaColor(q: WidgetQuota): string {
    if (q.state === 'exhausted') return this.palette.statusDanger;
    if (q.state === 'runs_out') return this.palette.statusWarning;
    if (q.state === 'unknown') return this.palette.textMuted;
    return this.palette.textPrimary;
  }

  private quotaBarColor(q: WidgetQuota): string {
    if (q.state === 'exhausted') return this.palette.statusDanger;
    if (q.state === 'runs_out') return this.palette.statusWarning;
    return this.palette.textPrimary;
  }

  private fmtSnapSoon(iso: string, withTime: boolean): string {
    const ms = Date.parse(iso);
    const refMs = Date.parse(this.snapshot.asOfUtc);
    if (!Number.isFinite(ms) || !Number.isFinite(refMs)) return '—';
    try {
      const date = localDateInZone(ms, this.snapshot.displayZone);
      const refDate = localDateInZone(refMs, this.snapshot.displayZone);
      const days = diffDays(refDate, date);
      const p = zonedParts(ms, this.snapshot.displayZone);
      const suffix = withTime ? ` ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` : '';
      if (days === 0) return `今天${suffix}`;
      if (days === 1) return `明天${suffix}`;
      if (days > 1 && days < 7) return `${WEEKDAYS_FULL[weekdayIndex(date)]}${suffix}`;
      return `${p.month}月${p.day}日${suffix}`;
    } catch (_) {
      return iso.slice(5, 10);
    }
  }

  private quotaNote(q: WidgetQuota): string {
    if (q.state === 'unknown') return '读数未知';
    if (q.state === 'exhausted') return `已用完 · ${this.fmtSnapSoon(q.resetAtUtc, true)} 重置`;
    if (q.state === 'runs_out' && q.runsOutAtUtc) {
      return `${this.fmtSnapSoon(q.runsOutAtUtc, false)}用完`;
    }
    return `${this.fmtSnapSoon(q.resetAtUtc, true)} 重置`;
  }

  private quotaNoteColor(q: WidgetQuota): string {
    return q.state === 'ok' ? this.palette.textMuted : this.quotaColor(q);
  }

  @Builder
  quotaBar(q: WidgetQuota, height: number) {
    Stack({ alignContent: Alignment.Start }) {
      if (q.remainingFraction !== null && q.remainingFraction > 0) {
        Row().width(`${q.remainingFraction * 100}%`).height(height)
          .borderRadius(Radius.full).backgroundColor(this.quotaBarColor(q))
      }
    }.width('100%').height(height).backgroundColor(this.palette.bgSubtle).borderRadius(Radius.full).clip(true)
  }

  @Builder
  noQuota() {
    Text('暂无额度数据').fontSize(11).lineHeight(16).fontColor(this.palette.textMuted)
  }

  @Builder
  quotaCompact() {
    Column({ space: 2 }) {
      this.eyebrow(this.quotas().length > 0 ? this.quotas()[0].name : '套餐额度')
      if (this.quotas().length === 0) {
        Text('暂无额度数据').height(18).fontSize(9).lineHeight(18).fontColor(this.palette.textMuted)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      } else {
        Row({ space: 8 }) {
          Text(this.quotaPct(this.quotas()[0]))
            .fontSize(17).lineHeight(18).fontWeight(700).letterSpacing(-0.45)
            .fontColor(this.quotaColor(this.quotas()[0])).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.quotaNote(this.quotas()[0]))
            .fontSize(8.5).lineHeight(18).fontColor(this.quotaNoteColor(this.quotas()[0]))
            .fontFeature('tnum 1').maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1).textAlign(TextAlign.End)
        }.width('100%').height(18).opacity(this.dataOpacity())
        Column() {
          this.quotaBar(this.quotas()[0], 4)
        }.width('100%').opacity(this.dataOpacity())
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
  }

  @Builder
  quotaRow(q: WidgetQuota, medium: boolean, inset: number) {
    if (medium) {
      Row({ space: 10 }) {
        Text(q.name).fontSize(11.5).lineHeight(16).fontWeight(600).fontColor(this.palette.textPrimary)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width(104)
        Column({ space: 2 }) {
          this.quotaBar(q, 5)
          Text(this.quotaNote(q))
            .fontSize(9.5).lineHeight(12).fontColor(this.quotaNoteColor(q)).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text(this.quotaPct(q))
          .fontSize(13).lineHeight(16).fontWeight(700).fontColor(this.quotaColor(q)).fontFeature('tnum 1')
          .width(36).textAlign(TextAlign.End).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').height(19).alignItems(VerticalAlign.Center).padding({ right: inset })
    } else {
      Column({ space: 4 }) {
        Row({ space: 8 }) {
          Text(q.name).fontSize(11).lineHeight(14).fontWeight(600).fontColor(this.palette.textPrimary)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          Text(this.quotaPct(q))
            .fontSize(12).lineHeight(14).fontWeight(700).fontColor(this.quotaColor(q)).fontFeature('tnum 1')
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%').height(14)
        this.quotaBar(q, 4)
      }.width('100%')
    }
  }

  @Builder
  quotaDial(q: WidgetQuota, medium: boolean) {
    Stack({ alignContent: Alignment.Center }) {
      if (q.remainingFraction === null) {
        Circle().width(medium ? 43.5 : 27).height(medium ? 43.5 : 27)
          .fill(Color.Transparent).stroke(this.palette.borderStrong)
          .strokeWidth(medium ? 2.5 : 1).strokeDashArray([2, 3]).accessibilityLevel('no')
      } else {
        Progress({ value: Math.max(0, Math.min(1, q.remainingFraction)) * 100, total: 100, type: ProgressType.Ring })
          .width('100%').height('100%').style({ strokeWidth: medium ? 4.5 : 3, shadow: false })
          .backgroundColor(q.remainingFraction <= 0 ? this.palette.statusDangerBg : this.palette.bgSubtle)
          .color(this.quotaColor(q)).accessibilityLevel('no')
      }
      Text(this.quotaPct(q))
        .fontSize(medium ? 12 : 8.5).fontWeight(FontWeight.Bold)
        .fontColor(this.quotaColor(q)).fontFeature('tnum 1')
    }
    .width(medium ? 48 : 30).height(medium ? 48 : 30)
    .accessibilityText(`${q.name}剩余 ${q.remainingFraction === null ? '未知' : this.quotaPct(q)}`)
  }

  @Builder
  quotaDialText(q: WidgetQuota, centered: boolean) {
    Column({ space: 1 }) {
      Text(q.name).width('100%').fontSize(11).lineHeight(14).fontWeight(FontWeight.Medium)
        .fontColor(this.palette.textPrimary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(centered ? TextAlign.Center : TextAlign.Start)
      Text(this.quotaNote(q)).width('100%').fontSize(9).lineHeight(11).fontColor(this.quotaNoteColor(q))
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).fontFeature('tnum 1')
        .textAlign(centered ? TextAlign.Center : TextAlign.Start)
    }.width('100%')
  }

  @Builder
  quotaRingList(medium: boolean) {
    if (medium) {
      Row({ space: 6 }) {
        ForEach(this.quotas().slice(0, 4), (q: WidgetQuota) => {
          Column({ space: 5 }) {
            this.quotaDial(q, true)
            this.quotaDialText(q, true)
          }.layoutWeight(1)
        }, (q: WidgetQuota, idx: number) => this.quotaKey(q, idx))
      }.width('100%').padding({ right: this.refreshInset() }).opacity(this.dataOpacity())
    } else {
      Column({ space: 4 }) {
        ForEach(this.quotas().slice(0, 3), (q: WidgetQuota) => {
          Row({ space: 6 }) {
            this.quotaDial(q, false)
            Column() {
              this.quotaDialText(q, false)
            }.layoutWeight(1)
          }.width('100%')
        }, (q: WidgetQuota, idx: number) => this.quotaKey(q, idx))
      }.width('100%').opacity(this.dataOpacity())
    }
  }

  private quotaKey(q: WidgetQuota, idx: number): string {
    return `${idx}:${q.name}:${q.state}:${q.remainingFraction ?? 'u'}:${q.resetAtUtc}:${q.runsOutAtUtc}`;
  }

  @Builder
  quotaList(medium: boolean) {
    if (this.quotas().length === 0) {
      this.noQuota()
    } else if (this.quotaLayout === 'cards') {
      this.quotaRingList(medium)
    } else {
      Column({ space: 8 }) {
        ForEach(this.quotas().slice(0, medium ? 4 : 3), (q: WidgetQuota, idx: number) => {
          this.quotaRow(q, medium, medium && idx === Math.min(3, this.quotas().length - 1) ? this.refreshInset() : 0)
        }, (q: WidgetQuota, idx: number) => this.quotaKey(q, idx))
      }.width('100%').opacity(this.dataOpacity())
    }
  }

  @Builder
  quotaSmall() {
    Column() {
      this.eyebrow('套餐额度')
      this.quotaList(false)
      this.asOfRow(true, this.refreshInset())
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  quotaMedium() {
    Column() {
      Row({ space: 12 }) {
        Text('套餐额度').fontSize(10).lineHeight(14).fontWeight(600).letterSpacing(0.4)
          .fontColor(this.palette.textSecondary).layoutWeight(1)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.isStale()) {
          this.stalePill()
        } else {
          this.asOfRow(false)
        }
      }.width('100%').height(14)
      this.quotaList(true)
    }.width('100%').height('100%').justifyContent(FlexAlign.SpaceBetween).alignItems(HorizontalAlign.Start)
  }

  @Builder
  widgetContent() {
    if ((this.empty.length > 0 || !this.snapshot.asOfUtc) && this.layout === 'compact') {
      Column({ space: 2 }) {
        this.eyebrow(EDITION_NAME)
        Text(this.empty || `打开 ${EDITION_NAME} 生成快照`).height(16).fontSize(10).lineHeight(16)
          .fontColor(this.palette.textSecondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
    } else if (this.empty.length > 0 || !this.snapshot.asOfUtc) {
      Column({ space: 4 }) {
        Text(EDITION_NAME).fontSize(10).fontWeight(600).fontColor(this.palette.textMuted)
        Text(this.empty || `打开 ${EDITION_NAME} 生成快照`).fontSize(12).fontColor(this.palette.textSecondary)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.width('100%').height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start)
    } else if (this.variant === 'countdown') {
      if (this.layout === 'compact') {
        this.countdownCompact()
      } else if (this.layout === 'small') {
        this.countdownSmall()
      } else {
        this.countdownMedium()
      }
    } else if (this.variant === 'timeline') {
      if (this.layout === 'compact') {
        this.timelineCompact()
      } else if (this.layout === 'small') {
        this.timelineSmall()
      } else {
        this.timelineMedium()
      }
    } else if (this.variant === 'ledger') {
      if (this.layout === 'compact') {
        this.ledgerCompact()
      } else if (this.layout === 'small') {
        this.ledgerSmall()
      } else {
        this.ledgerMedium()
      }
    } else if (this.variant === 'calendar') {
      if (this.layout === 'compact') {
        this.calendarCompact()
      } else if (this.layout === 'small') {
        this.calendarSmall()
      } else {
        this.calendarMedium()
      }
    } else if (!STORE_OFFLINE && this.variant === 'quota') {
      if (this.layout === 'compact') {
        this.quotaCompact()
      } else if (this.layout === 'small') {
        this.quotaSmall()
      } else {
        this.quotaMedium()
      }
    } else {
      if (this.layout === 'compact') {
        this.summaryCompact()
      } else if (this.layout === 'small') {
        this.summarySmall()
      } else {
        this.summaryMedium()
      }
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (!this.empty && this.snapshot.asOfUtc && this.sketchWidth() > 0) {
        this.sketchLayer()
      }
      Column() {
        this.widgetContent()
      }.width('100%').height('100%')
        .padding({ left: this.shellSize().padX, right: this.shellSize().padX + (this.layout === 'compact' ? this.refreshInset() : 0),
          top: this.shellSize().padY, bottom: this.shellSize().padY })
    }
    .width('100%')
    .constraintSize(this.preview ? { maxWidth: this.shellSize().width } : {})
    .height(this.preview ? this.shellSize().height : '100%')
    .backgroundColor(this.palette.bgSurface)
    .border({ width: 1, color: this.palette.borderDefault })
    .borderRadius(this.shellSize().radius)
    .clip(true)
    .shadow(this.preview ? {
      radius: 10,
      color: this.palette.bgCanvas === '#0E0E10' ? 'rgba(0, 0, 0, 0.35)' : 'rgba(20, 20, 19, 0.06)',
      offsetX: 0,
      offsetY: 3
    } : { radius: 0, color: Color.Transparent, offsetX: 0, offsetY: 0 })
  }
}
