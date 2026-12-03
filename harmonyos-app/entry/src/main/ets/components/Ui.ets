import { brandOf } from '../core/brands';
import { BRAND_GLYPHS } from '../core/brandGlyphs';
import { LengthMetricsUnit } from '@kit.ArkUI';
import { curves } from '@kit.ArkUI';
import { addDays, diffDays, isValidLocalDate, parseLocalDate, weekdayIndex } from '../core/localDate';
import { currencyExponent, formatMinor } from '../core/money';
import { localDateInZone, zonedParts } from '../core/timezone';
import {
  CoverageStatus, CycleUnit, DecisionState, ReminderStatus, SubscriptionCategory, SubscriptionStatus
} from '../core/types';
import { Palette, LIGHT, Radius, Spacing, TypeStyle, body, caption, cardTitle, fontSans, micro, title } from '../theme/Tokens';
import { hapticTap } from '../platform/Haptics';

export type UiTone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info' | 'outline';

export function toneFg(palette: Palette, tone: UiTone): string {
  switch (tone) {
    case 'positive': return palette.statusPositive;
    case 'warning': return palette.statusWarning;
    case 'danger': return palette.statusDanger;
    case 'info': return palette.statusInfo;
    default: return palette.textSecondary;
  }
}

export function toneBg(palette: Palette, tone: UiTone): string {
  switch (tone) {
    case 'positive': return palette.statusPositiveBg;
    case 'warning': return palette.statusWarningBg;
    case 'danger': return palette.statusDangerBg;
    case 'info': return palette.statusInfoBg;
    case 'outline': return 'transparent';
    default: return palette.bgSubtle;
  }
}

export function cardShadow(palette: Palette): ShadowOptions {
  return {
    radius: 4,
    color: palette.bgCanvas === '#0E0E10' ? 'rgba(0, 0, 0, 0.28)' : 'rgba(20, 20, 19, 0.04)',
    offsetX: 0,
    offsetY: 1
  };
}

export class TypographyModifier implements AttributeModifier<TextAttribute> {
  private style: TypeStyle;
  private ink: string;

  constructor(style: TypeStyle, ink: string) {
    this.style = style;
    this.ink = ink;
  }

  applyNormalAttribute(text: TextAttribute): void {
    text.fontSize(this.style.size).lineHeight(this.style.lineHeight).fontWeight(this.style.weight)
      .letterSpacing(this.style.letterSpacing).fontFamily(fontSans).fontColor(this.ink);
  }
}

export class SurfaceModifier implements AttributeModifier<ColumnAttribute> {
  private palette: Palette;
  private padded: boolean;

  constructor(palette: Palette, padded: boolean = true) {
    this.palette = palette;
    this.padded = padded;
  }

  applyNormalAttribute(column: ColumnAttribute): void {
    column.width('100%').alignItems(HorizontalAlign.Start)
      .padding(this.padded ? Spacing.cardPad : 0)
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette));
  }
}

/* ---------- Formatting helpers (aligned with Claude Web lib/format.ts) ---------- */

const WEEKDAYS_CN = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function fmtDateShort(date: string, today?: string): string {
  if (!isValidLocalDate(date)) return date;
  const p = parseLocalDate(date);
  const sameYear = !!today && isValidLocalDate(today) && parseLocalDate(today).year === p.year;
  return sameYear ? `${p.month}月${p.day}日` : `${p.year}年${p.month}月${p.day}日`;
}

export function fmtDateWeek(date: string): string {
  if (!isValidLocalDate(date)) return date;
  const p = parseLocalDate(date);
  return `${p.month}月${p.day}日 ${WEEKDAYS_CN[weekdayIndex(date)]}`;
}

export function fmtRelativeDays(days: number): string {
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  if (days === -1) return '昨天';
  if (days > 1) return `${days} 天后`;
  return `${Math.abs(days)} 天前`;
}

export function fmtCycle(unit: CycleUnit, interval: number): string {
  const n = Math.max(1, Math.floor(interval));
  if (n === 1) {
    switch (unit) {
      case 'day': return '每天';
      case 'week': return '每周';
      case 'month': return '每月';
      case 'year': return '每年';
    }
  }
  switch (unit) {
    case 'day': return `每 ${n} 天`;
    case 'week': return `每 ${n} 周`;
    case 'month': return `每 ${n} 个月`;
    case 'year': return `每 ${n} 年`;
  }
}

export function unitShort(unit: CycleUnit): string {
  switch (unit) {
    case 'day': return '天';
    case 'week': return '周';
    case 'month': return '月';
    case 'year': return '年';
  }
}

export function fmtInstantShort(iso: string, zone: string): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso.slice(0, 16).replace('T', ' ');
  try {
    const p = zonedParts(ms, zone);
    const hh = String(p.hour).padStart(2, '0');
    const mm = String(p.minute).padStart(2, '0');
    return `${p.month}月${p.day}日 ${hh}:${mm}`;
  } catch (_) {
    return iso.slice(5, 16).replace('T', ' ');
  }
}

export function fmtSoon(iso: string, zone: string, nowMs: number, withTime: boolean = true): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return '—';
  try {
    const date = localDateInZone(ms, zone);
    const todayDate = localDateInZone(nowMs, zone);
    const days = diffDays(todayDate, date);
    const p = zonedParts(ms, zone);
    const time = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
    const suffix = withTime ? ` ${time}` : '';
    if (days === 0) return `今天${suffix}`;
    if (days === 1) return `明天${suffix}`;
    if (days > 1 && days < 7) return `${WEEKDAYS_CN[weekdayIndex(date)]}${suffix}`;
    return `${p.month}月${p.day}日${suffix}`;
  } catch (_) {
    const d = new Date(ms);
    const base = `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
    if (!withTime) return `${base}(UTC)`;
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${base} ${hh}:${mm} UTC`;
  }
}

export function fmtAgo(iso: string, nowMs: number): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed) || !Number.isFinite(nowMs)) return '—';
  const diffMs = nowMs - parsed;
  if (diffMs < -5 * 60000) return '时间异常';
  const diffMin = Math.max(0, Math.round(diffMs / 60000));
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr} 小时前`;
  return `${Math.round(diffHr / 24)} 天前`;
}

export function currencySymbol(currency: string): string {
  switch (currency.toUpperCase()) {
    case 'CNY': return '¥';
    case 'JPY': return '¥';
    case 'USD': return '$';
    case 'EUR': return '€';
    case 'GBP': return '£';
    case 'HKD': return 'HK$';
    case 'TWD': return 'NT$';
    case 'KRW': return '₩';
    case 'SGD': return 'S$';
    case 'CAD': return 'CA$';
    case 'AUD': return 'A$';
    default: return currency.toUpperCase() + ' ';
  }
}

function addCommas(digits: string): string {
  let out = '';
  let count = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    if (count > 0 && count % 3 === 0) out = ',' + out;
    out = digits.charAt(i) + out;
    count++;
  }
  return out;
}

export interface MoneyParts {
  negative: boolean;
  symbol: string;
  integer: string;
  fraction: string;
}

export function splitMoneyParts(minor: number, currency: string): MoneyParts {
  const exp = currencyExponent(currency);
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const scale = Math.pow(10, exp);
  const intVal = Math.floor(abs / scale);
  const fracVal = abs % scale;
  const fraction = exp > 0 ? '.' + String(fracVal).padStart(exp, '0') : '';
  return {
    negative: negative,
    symbol: currencySymbol(currency),
    integer: addCommas(String(intVal)),
    fraction: fraction
  };
}

export function fmtCompactMoney(minor: number, currency: string): string {
  const p = splitMoneyParts(minor, currency);
  const sign = p.negative ? '-' : '';
  const dropFrac = p.fraction === '.00' || p.fraction === '.000';
  return `${sign}${p.symbol}${p.integer}${dropFrac ? '' : p.fraction}`;
}

function categorySymbol(value: SubscriptionCategory): Resource {
  switch (value) {
    case 'coding': return $r('sys.symbol.code_square');
    case 'api_credit': return $r('sys.symbol.coins_circle');
    case 'infra': return $r('sys.symbol.externaldrive');
    default: return $r('sys.symbol.archivebox');
  }
}

/* ---------- Labels ---------- */

export const DECISION_LABELS = ['待决定', '继续留用', '计划取消', '已确认取消'];
export const DECISION_SHORT = ['待定', '留用', '计划退', '已退'];
export const CATEGORY_LABELS = ['聊天', '编程', 'API / 充值', '基础设施', '其他'];
export const STATUS_LABELS = ['活跃', '已暂停', '已取消'];
export const CYCLE_LABELS = ['天', '周', '月', '年'];

export function decisionLabel(value: DecisionState): string {
  if (value === 'keep') return DECISION_LABELS[1];
  if (value === 'cancel_planned') return DECISION_LABELS[2];
  return value === 'cancel_confirmed' ? DECISION_LABELS[3] : DECISION_LABELS[0];
}

export function decisionTone(value: DecisionState): UiTone {
  if (value === 'keep') return 'positive';
  if (value === 'cancel_planned') return 'info';
  if (value === 'cancel_confirmed') return 'neutral';
  return 'warning';
}

export function categoryLabel(value: SubscriptionCategory): string {
  if (value === 'chat') return CATEGORY_LABELS[0];
  if (value === 'coding') return CATEGORY_LABELS[1];
  if (value === 'api_credit') return CATEGORY_LABELS[2];
  return value === 'infra' ? CATEGORY_LABELS[3] : CATEGORY_LABELS[4];
}

export function statusLabel(value: SubscriptionStatus): string {
  return value === 'active' ? STATUS_LABELS[0] : value === 'paused' ? STATUS_LABELS[1] : STATUS_LABELS[2];
}

export function reminderLabel(value: ReminderStatus): string {
  if (value === 'scheduled') return '已排程';
  if (value === 'pending') return '待排程';
  if (value === 'failed') return '失败';
  return value === 'canceled' ? '已撤销' : '降级';
}

export function reminderTone(value: ReminderStatus): UiTone {
  if (value === 'scheduled') return 'positive';
  if (value === 'failed') return 'danger';
  if (value === 'degraded') return 'warning';
  if (value === 'canceled') return 'outline';
  return 'neutral';
}

export function coverageLabel(status: CoverageStatus): string {
  switch (status) {
    case 'healthy': return '正常';
    case 'sync_stalled': return '同步停滞';
    case 'known_gap': return '已知缺口';
    case 'observed_zero': return '已观测零用量';
    case 'unassigned_usage': return '待认领';
    case 'unpriced_usage': return '未计价';
  }
  return '未知';
}

export function coverageTone(status: CoverageStatus): UiTone {
  switch (status) {
    case 'healthy': return 'positive';
    case 'sync_stalled': return 'danger';
    case 'known_gap': return 'warning';
    case 'observed_zero': return 'neutral';
    case 'unassigned_usage': return 'info';
    case 'unpriced_usage': return 'warning';
  }
  return 'neutral';
}

/* ---------- Reusable Builders ---------- */

@Builder
export function action(text: string, palette: Palette, press: () => void, primary: boolean = false) {
  Button(text, { type: ButtonType.Normal })
    .fontSize(caption.size).fontWeight(FontWeight.Medium)
    .fontColor(primary ? palette.accentOnPrimary : palette.textPrimary)
    .backgroundColor(primary ? palette.accentPrimary : palette.bgSubtle)
    .borderRadius(Radius.md).height(36)
    .padding({ left: 14, right: 14 })
    .onClick(press)
}

@Builder
export function badge(label: string, ink: string, fill: string) {
  Text(label)
    .fontSize(micro.size).lineHeight(14).fontWeight(FontWeight.Medium)
    .fontColor(ink)
    .padding({ left: 8, right: 8, top: 4, bottom: 4 })
    .backgroundColor(fill)
    .borderRadius(Radius.full)
    .maxLines(1)
}

@Builder
export function sectionTitle(label: string, palette: Palette) {
  Text(label).attributeModifier(new TypographyModifier(cardTitle, palette.textPrimary)).padding({ left: 4 })
}

@Builder
export function emptyState(label: string, hint: string, palette: Palette) {
  Column({ space: 6 }) {
    SymbolGlyph($r('sys.symbol.inbox'))
      .fontSize(26)
      .fontColor([palette.textMuted])
    Text(label).attributeModifier(new TypographyModifier(cardTitle, palette.textPrimary))
    Text(hint).attributeModifier(new TypographyModifier(caption, palette.textMuted)).textAlign(TextAlign.Center)
  }
  .width('100%')
  .padding({ top: 28, bottom: 28, left: 20, right: 20 })
  .alignItems(HorizontalAlign.Center)
  .backgroundColor(palette.bgSurface)
  .border({ width: 1, color: palette.borderDefault, radius: Radius.lg })
}

@Builder
export function field(label: string, value: string, placeholder: string, palette: Palette, change: (value: string) => void,
  maximum: number = 200) {
  Column({ space: 6 }) {
    Text(label).attributeModifier(new TypographyModifier(caption, palette.textSecondary))
    TextInput({ text: value, placeholder: placeholder })
      .height(44).fontSize(body.size).fontColor(palette.textPrimary).placeholderColor(palette.textMuted)
      .backgroundColor(palette.bgSurface)
      .border({ width: 1, color: palette.borderDefault, radius: Radius.md })
      .maxLength(maximum)
      .accessibilityText(label).onChange(change)
  }.width('100%').alignItems(HorizontalAlign.Start)
}

@Builder
export function line(palette: Palette, insetLeft: number = 0) {
  Divider().color(palette.borderDefault).strokeWidth(0.8).margin({ left: insetLeft })
}

/* ---------- Claude-faithful Visual Components ---------- */

@Component
export struct AmountText {
  @Prop @Watch('updateParts') minor: number = 0;
  @Prop @Watch('updateParts') currency: string = 'CNY';
  @Prop amountSize: 'display' | 'title' | 'body' = 'body';
  @Prop muted: boolean = false;
  @Prop palette: Palette = LIGHT;
  @State parts: MoneyParts = splitMoneyParts(0, 'CNY');

  aboutToAppear(): void {
    this.updateParts();
  }

  private updateParts(): void {
    this.parts = splitMoneyParts(this.minor, this.currency);
  }

  private intSize(): number {
    if (this.amountSize === 'display') return 34;
    if (this.amountSize === 'title') return 22;
    return 14;
  }

  private subSize(): number {
    if (this.amountSize === 'display') return 20;
    if (this.amountSize === 'title') return 14;
    return 12;
  }

  build() {
    Row() {
      Text() {
        if (this.parts.negative) {
          Span('-').fontSize(this.intSize()).fontWeight(this.amountSize === 'display' ? FontWeight.Bold : FontWeight.Medium)
            .fontColor(this.muted ? this.palette.textSecondary : this.palette.textPrimary)
        }
        Span(this.parts.symbol)
          .fontSize(this.subSize())
          .fontWeight(this.amountSize === 'display' ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.palette.textMuted)
        Span(this.parts.integer)
          .fontSize(this.intSize())
          .fontWeight(this.amountSize === 'display' ? FontWeight.Bold : FontWeight.Medium)
          .fontColor(this.muted ? this.palette.textSecondary : this.palette.textPrimary)
        if (this.parts.fraction.length > 0) {
          Span(this.parts.fraction)
            .fontSize(this.subSize())
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.textMuted)
        }
      }
      .fontFamily(fontSans)
      .fontFeature('tnum 1')
      .maxLines(1)
      .letterSpacing(this.amountSize === 'display' ? -0.9 : this.amountSize === 'title' ? -0.4 : 0)
    }
  }
}

const CHAT_BUBBLE_PATH = 'M5 4H19Q22 4 22 7V15Q22 18 19 18H9L4 21V17.8Q2 17 2 15V7Q2 4 5 4Z';
const iconPaths = new Map<string, Path2D>();

function iconPath(commands: string): Path2D {
  const cached = iconPaths.get(commands);
  if (cached) return cached;
  const path = new Path2D(commands, LengthMetricsUnit.PX);
  iconPaths.set(commands, path);
  return path;
}

@Component
export struct SubscriptionIcon {
  @Prop @Watch('onImageUriChange') imageUri: string = '';
  @State failedImageUri: string = '';
  @Prop @Watch('redraw') name: string = '';
  @Prop @Watch('redraw') category: SubscriptionCategory = 'other';
  @Prop @Watch('redraw') dim: boolean = false;
  @Prop @Watch('redraw') palette: Palette = LIGHT;
  @Prop tileSize: number = 40;
  @Prop markSize: number = 19;
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(
    new RenderingContextSettings(true), LengthMetricsUnit.PX);
  private ready: boolean = false;
  private painted: string = '';

  private tone(): string {
    return this.dim ? this.palette.textMuted : this.palette.textSecondary;
  }

  private tileRadius(): number {
    return Math.min(Radius.md, Math.round(this.tileSize / 4));
  }

  private onImageUriChange(): void {
    this.painted = '';
    this.failedImageUri = '';
    if (this.imageUri) this.ready = false;
    else this.redraw();
  }

  private redraw(): void {
    if (!this.ready) return;
    const size = Math.min(this.ctx.width, this.ctx.height);
    if (size <= 0) return;
    const brand = brandOf(this.name);
    if (!brand && this.category !== 'chat') return;
    const tone = this.tone();
    const key = `${this.ctx.width}:${this.ctx.height}:${brand?.key ?? 'chat'}:${tone}`;
    if (key === this.painted) return;
    this.painted = key;
    this.ctx.clearRect(0, 0, this.ctx.width, this.ctx.height);
    // SVG path commands are in physical pixels. Scale the 24-unit mark to the canvas in px.
    this.ctx.save();
    this.ctx.translate((this.ctx.width - size) / 2, (this.ctx.height - size) / 2);
    this.ctx.scale(size / 24, size / 24);
    this.ctx.fillStyle = tone;
    if (brand) {
      for (const glyph of BRAND_GLYPHS[brand.key]) {
        this.ctx.globalAlpha = glyph.opacity ?? 1;
        this.ctx.fill(iconPath(glyph.d), glyph.evenOdd ? 'evenodd' : 'nonzero');
      }
    } else {
      this.ctx.lineWidth = 1.7;
      this.ctx.lineJoin = 'round';
      this.ctx.strokeStyle = tone;
      this.ctx.stroke(iconPath(CHAT_BUBBLE_PATH));
    }
    this.ctx.restore();
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.imageUri && this.imageUri !== this.failedImageUri) {
        ForEach([this.imageUri], (uri: string) => {
          Image(uri)
            .width(this.tileSize - 2).height(this.tileSize - 2)
            .objectFit(ImageFit.Contain).interpolation(ImageInterpolation.High)
            .borderRadius(this.tileRadius() - 1)
            .opacity(this.dim ? 0.6 : 1)
            .onError(() => {
              if (uri === this.imageUri) this.failedImageUri = uri;
            })
        }, (uri: string) => uri)
      } else if (brandOf(this.name) || this.category === 'chat') {
        Canvas(this.ctx).width(this.markSize).height(this.markSize)
          .onReady(() => {
            this.ready = true;
            this.painted = '';
            this.redraw();
          })
          .onAreaChange(() => this.redraw())
      } else {
        SymbolGlyph(categorySymbol(this.category))
          .fontSize(this.markSize)
          .fontColor([this.tone()])
      }
    }
    .width(this.tileSize).height(this.tileSize)
    .backgroundColor(this.palette.bgSubtle)
    .border({ width: 1, color: this.palette.borderDefault, radius: this.tileRadius() })
    .accessibilityLevel('no')
  }
}

@Component
export struct IconTile {
  @Prop symbol: Resource = $r('sys.symbol.gearshape');
  @Prop tone: UiTone = 'neutral';
  @Prop tileSize: number = 32;
  @Prop palette: Palette = LIGHT;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      SymbolGlyph(this.symbol)
        .fontSize(Math.round(this.tileSize * 0.52))
        .fontColor([toneFg(this.palette, this.tone)])
    }
    .width(this.tileSize).height(this.tileSize)
    .backgroundColor(toneBg(this.palette, this.tone))
    .borderRadius(9)
  }
}

@Component
export struct DateTile {
  @Prop date: string = '';
  @Prop today: string = '';
  @Prop tone: 'neutral' | 'warning' | 'danger' = 'neutral';
  @Prop palette: Palette = LIGHT;

  private isToday(): boolean {
    return this.date === this.today;
  }

  private tileBorderColor(): string {
    if (this.isToday()) return this.palette.accentPrimary;
    if (this.tone === 'danger') return this.palette.statusDanger;
    if (this.tone === 'warning') return this.palette.statusWarning;
    return this.palette.borderDefault;
  }

  private monthColor(): string {
    if (this.isToday()) return this.palette.accentOnPrimary;
    if (this.tone === 'danger') return this.palette.statusDanger;
    if (this.tone === 'warning') return this.palette.statusWarning;
    return this.palette.textMuted;
  }

  build() {
    Column({ space: 0 }) {
      Text(isValidLocalDate(this.date) ? `${parseLocalDate(this.date).month}月` : '')
        .fontSize(9).lineHeight(11).fontWeight(FontWeight.Medium)
        .fontColor(this.monthColor())
        .opacity(this.isToday() ? 0.78 : 1)
      Text(isValidLocalDate(this.date) ? String(parseLocalDate(this.date).day) : '')
        .fontSize(17).lineHeight(20).fontWeight(FontWeight.Bold)
        .fontColor(this.isToday() ? this.palette.accentOnPrimary : this.palette.textPrimary)
        .fontFeature('tnum 1')
    }
    .width(40).height(42)
    .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    .backgroundColor(this.isToday() ? this.palette.accentPrimary : this.palette.bgSurface)
    .border({ width: 1, color: this.tileBorderColor(), radius: 10 })
  }
}

@Component
export struct CountdownTile {
  @Prop days: number | null = null;
  @Prop known: boolean = false;
  @Prop palette: Palette = LIGHT;

  private isOverdue(): boolean {
    return this.known && this.days !== null && this.days < 0;
  }

  private isUrgent(): boolean {
    return this.known && this.days !== null && this.days >= 0 && this.days <= 3;
  }

  private bg(): string {
    if (!this.known) return 'transparent';
    if (this.isOverdue()) return this.palette.statusDangerBg;
    if (this.isUrgent()) return this.palette.statusWarningBg;
    return this.palette.bgSubtle;
  }

  private fg(): string {
    if (!this.known) return this.palette.textMuted;
    if (this.isOverdue()) return this.palette.statusDanger;
    if (this.isUrgent()) return this.palette.statusWarning;
    return this.palette.textPrimary;
  }

  build() {
    Column({ space: 1 }) {
      if (this.known && this.days !== null) {
        Text(String(Math.abs(this.days)))
          .fontSize(19).lineHeight(21).fontWeight(FontWeight.Bold)
          .fontColor(this.fg()).fontFeature('tnum 1')
        Text(this.isOverdue() ? '天前' : this.days === 0 ? '今天' : '天')
          .fontSize(9).lineHeight(11).fontWeight(FontWeight.Medium)
          .fontColor(this.fg()).opacity(0.85)
      } else {
        Text('未知')
          .fontSize(10).lineHeight(12).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.textMuted)
      }
    }
    .width(46).height(46)
    .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
    .backgroundColor(this.bg())
    .border(this.known ? { width: 0, radius: 12 } : {
      width: 1, color: this.palette.borderStrong, style: BorderStyle.Dashed, radius: 12
    })
  }
}

export interface SegmentedOption {
  value: string;
  label: string;
}

@Component
export struct SegmentedBar {
  @Prop selected: string = '';
  @Prop options: SegmentedOption[] = [];
  @Prop compact: boolean = false;
  @Prop palette: Palette = LIGHT;
  @State innerWidth: number = 0;
  onSelect: (value: string) => void = () => {};

  private selectedIndex(): number {
    const idx = this.options.findIndex((o) => o.value === this.selected);
    return idx >= 0 ? idx : 0;
  }

  private slotWidth(): number {
    return this.innerWidth > 0 && this.options.length > 0 ? this.innerWidth / this.options.length : 0;
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      // Smooth spring-sliding white pill indicator
      if (this.innerWidth > 0 && this.options.length > 0) {
        Row()
          .width(this.slotWidth())
          .height(this.compact ? 28 : 32)
          .borderRadius(7)
          .backgroundColor(this.palette.bgSurface)
          .shadow(cardShadow(this.palette))
          .translate({ x: this.selectedIndex() * this.slotWidth() })
          .animation({ curve: curves.springMotion(0.28, 0.86) })
      }

      Row({ space: 0 }) {
        ForEach(this.options, (opt: SegmentedOption) => {
          Row() {
            Text(opt.label)
              .fontSize(this.compact ? 11 : 12)
              .fontWeight(opt.value === this.selected ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(opt.value === this.selected ? this.palette.textPrimary : this.palette.textSecondary)
              .maxLines(1)
          }
          .layoutWeight(1)
          .height(this.compact ? 28 : 32)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .borderRadius(7)
          .accessibilitySelected(opt.value === this.selected)
          .onClick(() => {
            if (opt.value !== this.selected) {
              hapticTap();
              this.onSelect(opt.value);
            }
          })
        }, (opt: SegmentedOption) => opt.value)
      }
      .width('100%')
      .onAreaChange((_oldArea: Area, newArea: Area) => {
        const w = Number(newArea.width);
        if (Number.isFinite(w) && w > 0 && Math.abs(w - this.innerWidth) > 0.5) {
          this.innerWidth = w;
        }
      })
    }
    .width('100%')
    .padding(3)
    .backgroundColor(this.palette.bgSubtle)
    .borderRadius(10)
  }
}

const DECISION_ORDER: DecisionState[] = ['undecided', 'keep', 'cancel_planned', 'cancel_confirmed'];

@Component
export struct DecisionControl {
  @Prop value: DecisionState = 'undecided';
  @Prop compact: boolean = false;
  @Prop palette: Palette = LIGHT;
  @State innerWidth: number = 0;
  onChange: (next: DecisionState) => void = () => {};

  private activeColor(state: DecisionState): string {
    if (state === 'undecided') return this.palette.statusWarning;
    if (state === 'keep') return this.palette.statusPositive;
    if (state === 'cancel_planned') return this.palette.statusInfo;
    return this.palette.textPrimary;
  }

  private selectedIndex(): number {
    const idx = DECISION_ORDER.indexOf(this.value);
    return idx >= 0 ? idx : 0;
  }

  private slotWidth(): number {
    return this.innerWidth > 0 ? this.innerWidth / DECISION_ORDER.length : 0;
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      if (this.innerWidth > 0) {
        Row()
          .width(this.slotWidth())
          .height(28)
          .borderRadius(7)
          .backgroundColor(this.palette.bgSurface)
          .shadow(cardShadow(this.palette))
          .translate({ x: this.selectedIndex() * this.slotWidth() })
          .animation({ curve: curves.springMotion(0.28, 0.86) })
      }

      Row({ space: 0 }) {
        ForEach(DECISION_ORDER, (state: DecisionState, idx: number) => {
          Row() {
            Text(this.compact ? DECISION_SHORT[idx] : DECISION_LABELS[idx])
              .fontSize(11)
              .fontWeight(state === this.value ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(state === this.value ? this.activeColor(state) : this.palette.textMuted)
              .maxLines(1)
          }
          .layoutWeight(1)
          .height(28)
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .borderRadius(7)
          .onClick(() => {
            if (state !== this.value) {
              hapticTap();
              this.onChange(state);
            }
          })
        }, (state: DecisionState) => state)
      }
      .width('100%')
      .onAreaChange((_oldArea: Area, newArea: Area) => {
        const w = Number(newArea.width);
        if (Number.isFinite(w) && w > 0 && Math.abs(w - this.innerWidth) > 0.5) {
          this.innerWidth = w;
        }
      })
    }
    .width('100%')
    .padding(3)
    .backgroundColor(this.palette.bgSubtle)
    .borderRadius(10)
  }
}

@Component
export struct StatusBadge {
  @Prop label: string = '';
  @Prop tone: UiTone = 'neutral';
  @Prop palette: Palette = LIGHT;

  build() {
    Text(this.label)
      .fontSize(11).lineHeight(14).fontWeight(FontWeight.Medium)
      .fontColor(toneFg(this.palette, this.tone))
      .padding({ left: 8, right: 8, top: 3, bottom: 3 })
      .backgroundColor(toneBg(this.palette, this.tone))
      .border(this.tone === 'outline' ? { width: 1, color: this.palette.borderDefault, radius: Radius.full } : { width: 0, radius: Radius.full })
      .maxLines(1)
  }
}

@Component
export struct MockTag {
  @Prop palette: Palette = LIGHT;

  build() {
    Text('MOCK')
      .fontSize(9.5).lineHeight(12).fontWeight(FontWeight.Medium)
      .fontColor(this.palette.textMuted)
      .letterSpacing(0.6)
      .padding({ left: 6, right: 6, top: 2, bottom: 2 })
      .border({ width: 1, color: this.palette.borderStrong, style: BorderStyle.Dashed, radius: 5 })
  }
}

@Component
export struct NoticeBox {
  @Prop message: string = '';
  @Prop tone: 'warning' | 'info' | 'danger' = 'warning';
  @Prop actionLabel: string = '';
  @Prop palette: Palette = LIGHT;
  onAction: () => void = () => {};

  build() {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.exclamationmark_message'))
        .fontSize(14)
        .fontColor([toneFg(this.palette, this.tone)])
        .margin({ top: 2 })
      Text(this.message)
        .fontSize(12).lineHeight(17).fontColor(toneFg(this.palette, this.tone))
        .layoutWeight(1)
      if (this.actionLabel.length > 0) {
        Text(this.actionLabel)
          .fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(toneFg(this.palette, this.tone))
          .decoration({ type: TextDecorationType.Underline, color: toneFg(this.palette, this.tone) })
          .padding({ left: 4, top: 2, bottom: 2 })
          .onClick(() => this.onAction())
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(toneBg(this.palette, this.tone))
    .borderRadius(10)
  }
}

@Component
export struct ProgressTrack {
  @Prop ratio: number = 0;
  @Prop tone: 'neutral' | 'positive' | 'warning' | 'danger' = 'neutral';
  @Prop trackHeight: number = 6;
  @Prop palette: Palette = LIGHT;

  private fill(): string {
    if (this.tone === 'positive') return this.palette.statusPositive;
    if (this.tone === 'warning') return this.palette.statusWarning;
    if (this.tone === 'danger') return this.palette.statusDanger;
    return this.palette.accentPrimary;
  }

  private clampedPct(): string {
    const v = Math.max(0, Math.min(1, this.ratio));
    return `${Math.round(v * 100)}%`;
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Row().width('100%').height(this.trackHeight).borderRadius(Radius.full).backgroundColor(this.palette.bgSubtle)
      if (this.ratio > 0) {
        Row().width(this.clampedPct()).height(this.trackHeight).borderRadius(Radius.full).backgroundColor(this.fill())
      }
    }.width('100%').height(this.trackHeight)
  }
}

interface CycleProgress {
  fraction: number;
  left: number;
}

export function billingCycleProgress(prev: string, next: string, today: string): CycleProgress {
  const total = Math.max(1, diffDays(prev, next));
  const done = Math.min(total, Math.max(0, diffDays(prev, today)));
  return { fraction: done / total, left: total - done };
}

@Component
export struct CycleProgressBar {
  @Prop prev: string = '';
  @Prop next: string = '';
  @Prop today: string = '';
  @Prop palette: Palette = LIGHT;

  private frac(): number {
    if (!this.prev || !this.next || !this.today) return 0;
    return billingCycleProgress(this.prev, this.next, this.today).fraction;
  }

  private leftDays(): number {
    if (!this.next || !this.today) return 99;
    return diffDays(this.today, this.next);
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Row().width('100%').height(2).borderRadius(Radius.full).backgroundColor(this.palette.borderDefault)
      Row()
        .width(`${Math.round(this.frac() * 100)}%`)
        .height(2)
        .borderRadius(Radius.full)
        .backgroundColor(this.leftDays() <= 3 ? this.palette.statusWarning : this.palette.textSecondary)
    }.width('100%').height(2)
  }
}

@Component
export struct ValueCompareBar {
  @Prop observed: number = 0;
  @Prop fee: number | null = null;
  @Prop dim: boolean = false;
  @Prop palette: Palette = LIGHT;

  private scaleMax(): number {
    return Math.max(1, this.observed, this.fee ?? 0);
  }

  private fillPct(): string {
    return `${Math.min(100, Math.max(2, Math.round((this.observed / this.scaleMax()) * 100)))}%`;
  }

  private feePct(): string {
    if (this.fee === null) return '0%';
    return `${Math.min(98, Math.max(1, Math.round((this.fee / this.scaleMax()) * 100)))}%`;
  }

  build() {
    Stack({ alignContent: Alignment.Start }) {
      Row().width('100%').height(6).borderRadius(Radius.full).backgroundColor(this.palette.bgSubtle)
      Row()
        .width(this.fillPct())
        .height(6)
        .borderRadius(Radius.full)
        .backgroundColor(this.dim ? this.palette.textMuted : this.palette.textPrimary)
      if (this.fee !== null) {
        Row()
          .width(2).height(12).borderRadius(Radius.full)
          .backgroundColor(this.palette.statusInfo)
          .position({ x: this.feePct(), y: -3 })
      }
    }.width('100%').height(12)
  }
}

export function previewFutureDatesLabel(dates: string[], today: string): string {
  return dates.map((d) => fmtDateShort(d, today)).join(' · ');
}

export function addDaysSafe(date: string, delta: number): string {
  return addDays(date, delta);
}
