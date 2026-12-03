import { customIconUri } from '../platform/CustomIconFiles';
import { pickCustomIcon } from '../platform/CustomIconPicker';
import { Subscription, SubscriptionCategory, SubscriptionStatus, SubscriptionTerm, CycleUnit, FxRate } from '../core/types';
import { STORE_OFFLINE } from '../core/edition';
import { uuidv7 } from '../core/ids';
import { pickSubscription, subscriptionDateIssue, CATEGORIES, STATUSES, CYCLE_UNITS } from '../core/validation';
import { isRestrictedDirectOpenUrl, safeActionUrl, validateSubscription, validateTerm } from '../core/backup';
import { addDays, daysInMonth, formatLocalDate, isValidLocalDate, parseLocalDate } from '../core/localDate';
import { advanceRenewal, inferCycleFromDates, renewalSequence } from '../core/cycle';
import { convertMinor, formatMinor, minorToDecimalString, parseMajorToMinor, resolvedFxRate, selectRate } from '../core/money';
import { listTimeZones, localDateInZone } from '../core/timezone';
import { SubscriptionTemplate } from '../core/templates';
import { CUSTOM_RELAY_TEMPLATE, CUSTOM_TEMPLATE, browseSubscriptionTemplates } from '../core/templateBrowsing';
import { FxFetchResult } from '../platform/FxFetcher';
import { isHapticsEnabled } from '../platform/Haptics';
import { Palette, LIGHT, Radius, Spacing, body, caption, cardTitle, micro } from '../theme/Tokens';
import {
  CATEGORY_LABELS, CYCLE_LABELS, STATUS_LABELS, SubscriptionIcon, fmtCompactMoney, fmtCycle, fmtDateShort
} from './Ui';

const CURRENCIES = ['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'SGD', 'TWD', 'KRW', 'CAD', 'AUD'];
const REMIND_CHOICES = [7, 3, 1, 0];

export interface EditDraft {
  existing: Subscription | null;
  iconFile: string;
  templateName: string;
  templateHasRefPrice: boolean;
  name: string;
  category: SubscriptionCategory;
  status: SubscriptionStatus;
  autoRenew: boolean;
  billingZone: string;
  renewal: string;
  renewalAt: string;
  deadline: string;
  anchor: string;
  amount: string;
  currency: string;
  unit: CycleUnit;
  interval: string;
  effective: string;
  url: string;
  offsets: string;
  note: string;
  origAmountMinor: number;
  origCurrency: string;
  origUnit: CycleUnit;
  origInterval: number;
}

export function makeDraft(existing: Subscription | null, term: SubscriptionTerm | null, template: SubscriptionTemplate,
  today: string, iconFile: string = ''): EditDraft {
  const validToday = isValidLocalDate(today);
  const templateNext = validToday
    ? advanceRenewal(today, {
      anchorDay: parseLocalDate(today).day,
      cycleUnit: template.cycleUnit,
      cycleInterval: template.cycleInterval,
      monthEndPolicy: 'clamp_to_month_end'
    })
    : '';
  const defaultNext = existing?.nextRenewalLocalDate ?? templateNext;
  const isCustom = template.key === 'custom' || template.key === 'custom-relay';
  const currency = term?.currency ?? template.currency;
  const amountVal = existing
    ? (term ? minorToDecimalString(term.amountMinor, term.currency) : '')
    : (template.amountMinor > 0 ? minorToDecimalString(template.amountMinor, template.currency) : '');
  const anchorVal = existing
    ? String(existing.anchorDay)
    : (isValidLocalDate(defaultNext) ? String(parseLocalDate(defaultNext).day) : '1');
  const defaultEff = existing ? defaultNext : (validToday && defaultNext && defaultNext < today ? defaultNext : (validToday ? today : ''));
  const initialRawUrl = existing?.cancelActionUrl ?? template.cancelActionUrl ?? '';
  const safeInitialUrl = initialRawUrl && !isRestrictedDirectOpenUrl(initialRawUrl)
    ? (safeActionUrl(initialRawUrl) ?? '') : '';
  return {
    existing: existing,
    iconFile: iconFile,
    templateName: existing ? '' : (isCustom ? '' : template.name),
    templateHasRefPrice: !existing && template.amountMinor > 0,
    name: existing?.name ?? (isCustom ? '' : template.name),
    category: existing?.category ?? template.category,
    status: existing?.status ?? 'active',
    autoRenew: existing?.autoRenew ?? template.autoRenew,
    billingZone: existing?.billingZone ?? template.billingZone,
    renewal: defaultNext,
    renewalAt: existing?.renewalAtUtc ?? '',
    deadline: existing?.cancelByLocalDate ?? '',
    anchor: anchorVal,
    amount: amountVal,
    currency: currency,
    unit: term?.cycleUnit ?? template.cycleUnit,
    interval: String(term?.cycleInterval ?? template.cycleInterval),
    effective: defaultEff,
    url: safeInitialUrl,
    offsets: existing ? existing.remindOffsetsDays.join(', ') : '3, 1',
    note: existing?.notes ?? template.note,
    origAmountMinor: term?.amountMinor ?? -1,
    origCurrency: term?.currency ?? currency,
    origUnit: term?.cycleUnit ?? template.cycleUnit,
    origInterval: term?.cycleInterval ?? template.cycleInterval
  };
}

export interface SubscriptionEdit {
  subscription: Subscription;
  term: SubscriptionTerm;
  termChanged: boolean;
}

export function translateDraft(draft: EditDraft): SubscriptionEdit {
  const old = draft.existing;
  const stamp = new Date().toISOString();
  const id = old?.id ?? uuidv7();
  const name = draft.name.trim();
  if (!name) throw new Error('请输入订阅名称');
  const currency = draft.currency.trim().toUpperCase();
  const amount = parseMajorToMinor(draft.amount.trim(), currency);
  if (amount === null) throw new Error('请输入有效的金额');
  const dateIssue = subscriptionDateIssue(draft.renewal, draft.deadline, old ? undefined : draft.effective);
  if (dateIssue) throw new Error(dateIssue);
  const rawUrl = draft.url.trim();
  if (rawUrl && isRestrictedDirectOpenUrl(rawUrl)) {
    throw new Error('为保护账号安全，不支持填写 Claude / Anthropic 官网直接跳转链接');
  }
  const url = rawUrl ? safeActionUrl(rawUrl) : null;
  if (rawUrl && !url) throw new Error('退订链接须为不含账号密码的 HTTP(S) 链接');
  const offsetDays = draft.offsets.trim()
    ? draft.offsets.split(/[,，]/).map((item) => {
      const text = item.trim();
      return /^\d+$/.test(text) ? Number(text) : -1;
    }).filter((n) => n >= 0)
    : [];
  const renewalParts = parseLocalDate(draft.renewal);
  const isMonthEnd = renewalParts.day === daysInMonth(renewalParts.year, renewalParts.month);
  const parsedAnchor = draft.anchor.trim() ? Number(draft.anchor) : renewalParts.day;
  const effectiveAnchor = isMonthEnd
    ? Math.min(31, Math.max(renewalParts.day, Number.isInteger(parsedAnchor) ? parsedAnchor : renewalParts.day))
    : renewalParts.day;
  const sub: Subscription = {
    id: id,
    name: name,
    category: draft.category,
    status: draft.status,
    autoRenew: draft.autoRenew,
    billingZone: draft.billingZone.trim() || 'UTC',
    nextRenewalLocalDate: draft.renewal,
    monthEndPolicy: 'clamp_to_month_end',
    anchorDay: effectiveAnchor,
    renewalAtUtc: draft.renewalAt.trim() || null,
    cancelByLocalDate: draft.deadline || null,
    cancelActionUrl: url,
    decisionState: old?.decisionState ?? 'undecided',
    remindOffsetsDays: Array.from(new Set<number>(offsetDays)).sort((a, b) => b - a),
    notes: draft.note,
    createdAtUtc: old?.createdAtUtc ?? stamp,
    updatedAtUtc: stamp,
    deletedAtUtc: old?.deletedAtUtc ?? null
  };
  if (!validateSubscription(sub)) throw new Error('请检查名称、账单时区、锚定日和提醒设置');
  if (sub.renewalAtUtc && localDateInZone(sub.renewalAtUtc, sub.billingZone) !== sub.nextRenewalLocalDate) {
    throw new Error('精确扣款时刻应与账单时区的续费日相符');
  }
  if (sub.renewalAtUtc && !/(?:Z|[+-]\d{2}:\d{2})$/.test(sub.renewalAtUtc)) {
    throw new Error('精确扣款时刻须包含 Z 或 UTC 偏移');
  }
  const intervalNum = Number(draft.interval);
  const effectiveDate = isValidLocalDate(draft.effective) ? draft.effective : draft.renewal;
  const termChanged = !old || draft.origAmountMinor < 0 || amount !== draft.origAmountMinor ||
    currency !== draft.origCurrency || draft.unit !== draft.origUnit || intervalNum !== draft.origInterval;
  const term: SubscriptionTerm = {
    id: uuidv7(),
    subscriptionId: id,
    effectiveFromLocalDate: effectiveDate,
    amountMinor: amount,
    currency: currency,
    cycleUnit: draft.unit,
    cycleInterval: intervalNum
  };
  if (termChanged && !validateTerm(term)) throw new Error('请检查价格生效日、币种和周期间隔（1–120）');
  return { subscription: pickSubscription(sub), term: term, termChanged: termChanged };
}

function dateObjFromLocal(dateStr: string): Date {
  if (isValidLocalDate(dateStr)) {
    const p = parseLocalDate(dateStr);
    const date = new Date(0);
    date.setFullYear(p.year, p.month - 1, p.day);
    date.setHours(0, 0, 0, 0);
    return date;
  }
  return new Date();
}

function localFromDateObj(d: Date): string {
  return formatLocalDate({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });
}

function templatePairs(templates: SubscriptionTemplate[]): SubscriptionTemplate[][] {
  const rows: Array<Array<SubscriptionTemplate>> = [];
  for (let i = 0; i < templates.length; i += 2) {
    if (i + 1 < templates.length) {
      rows.push([templates[i], templates[i + 1]]);
    } else {
      rows.push([templates[i]]);
    }
  }
  return rows;
}

/* ---------- Template Picker Sheet (clean 2-column rows, zero nested Grid-in-Scroll) ---------- */

@Component
export struct TemplatePickerSheet {
  @Prop palette: Palette = LIGHT;
  @Prop springOverscroll: boolean = true;
  @State query: string = '';
  @State rows: SubscriptionTemplate[][] = templatePairs(browseSubscriptionTemplates(''));
  private templateScroller: Scroller = new Scroller();
  onPick: (template: SubscriptionTemplate) => void = () => {};
  onClose: () => void = () => {};

  build() {
    Column() {
      Row() {
        Text('选择模板')
          .fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          .layoutWeight(1)
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([this.palette.textSecondary])
        }
        .width(34).height(34).borderRadius(17).backgroundColor(this.palette.bgSubtle)
        .onClick(() => this.onClose())
      }
      .width('100%')
      .padding({ left: Spacing.pageX, right: Spacing.pageX, top: 14, bottom: 8 })

      Column({ space: 8 }) {
        Search({ value: this.query, placeholder: '搜索模板' })
          .height(40).width('100%').maxLength(80)
          .backgroundColor(this.palette.bgSurface)
          .onChange((query: string) => {
            this.query = query;
            this.rows = templatePairs(browseSubscriptionTemplates(query));
            this.templateScroller.scrollEdge(Edge.Top);
          })
        Row({ space: 8 }) {
          Button(CUSTOM_TEMPLATE.name, { type: ButtonType.Normal })
            .height(36).layoutWeight(1).fontSize(caption.size).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
            .borderRadius(Radius.md).onClick(() => this.onPick(CUSTOM_TEMPLATE))
          if (!STORE_OFFLINE) {
            Button(CUSTOM_RELAY_TEMPLATE.name, { type: ButtonType.Normal })
              .height(36).layoutWeight(1).fontSize(caption.size).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.textPrimary).backgroundColor(this.palette.bgSubtle)
              .borderRadius(Radius.md).onClick(() => this.onPick(CUSTOM_RELAY_TEMPLATE))
          }
        }.width('100%')
      }.width('100%').padding({ left: Spacing.pageX, right: Spacing.pageX, bottom: 8 })

      Scroll(this.templateScroller) {
        Column({ space: 10 }) {
          Text(this.rows.length === 0 ? '没有找到匹配的模板' : '价格为参考价，添加前可修改。')
            .fontSize(caption.size).fontColor(this.palette.textMuted)
            .width('100%')

          Column({ space: 8 }) {
            ForEach(this.rows, (pair: SubscriptionTemplate[]) => {
              Row({ space: 8 }) {
                ForEach(pair, (t: SubscriptionTemplate) => {
                  Column({ space: 4 }) {
                    SubscriptionIcon({ name: t.name, category: t.category, tileSize: 30, markSize: 16, palette: this.palette })
                    Text(t.name)
                      .fontSize(body.size).fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.textPrimary)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      .width('100%')
                    Text(t.amountMinor > 0
                      ? `${fmtCompactMoney(t.amountMinor, t.currency)} ${fmtCycle(t.cycleUnit, t.cycleInterval)}`
                      : '自定义金额')
                      .fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                    Text(t.autoRenew ? t.vendor : `${t.vendor} · 按量`)
                      .fontSize(micro.size).fontColor(this.palette.textMuted)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                  }
                  .layoutWeight(1)
                  .constraintSize({ minHeight: 108 })
                  .alignItems(HorizontalAlign.Start)
                  .justifyContent(FlexAlign.SpaceBetween)
                  .padding(12)
                  .backgroundColor(this.palette.bgSurface)
                  .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                  .stateStyles({ normal: { .scale({ x: 1, y: 1 }) }, pressed: { .scale({ x: 0.98, y: 0.98 }) } })
                  .animation({ duration: 120, curve: Curve.EaseOut })
                  .onClick(() => this.onPick(t))
                }, (t: SubscriptionTemplate) => t.key)

                if (pair.length === 1) {
                  Blank().layoutWeight(1)
                }
              }.width('100%').alignItems(VerticalAlign.Top)
            }, (pair: SubscriptionTemplate[]) => pair.map((item) => item.key).join('|'))
          }.width('100%')
        }
        .width('100%')
        .padding({ left: Spacing.pageX, right: Spacing.pageX, top: 4, bottom: 36 })
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(this.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.bgElevated)
  }
}

/* ---------- Subscription Form Sheet (1:1 Claude layout + flat @State, zero lag) ---------- */

@Component
export struct SubscriptionEditor {
  @Prop palette: Palette = LIGHT;
  @Prop today: string = '';
  @Prop displayCurrency: string = 'CNY';
  @Prop @Watch('syncFromDraft') draft: EditDraft = makeDraft(null, null, CUSTOM_TEMPLATE, '');
  @Prop canBackToTemplate: boolean = false;
  @Prop filesDir: string = '';
  @State iconFile: string = '';
  @State pickingIcon: boolean = false;
  private pendingIcon: string = '';
  private iconRequest: number = 0;
  private editorVisible: boolean = false;
  @State name: string = '';
  @State category: SubscriptionCategory = 'other';
  @State status: SubscriptionStatus = 'active';
  @State autoRenew: boolean = true;
  @State billingZone: string = 'UTC';
  @State startDate: string = '';
  @State renewal: string = '';
  @State renewalAt: string = '';
  @State deadline: string = '';
  @State anchor: string = '1';
  @State amount: string = '';
  @State currency: string = 'USD';
  @State unit: CycleUnit = 'month';
  @State interval: string = '1';
  @State effective: string = '';
  @State url: string = '';
  @State remindDays: number[] = [3, 1];
  @State note: string = '';
  @State showAdvanced: boolean = false;
  @State cycleAutoHint: string = '';
  @State fxPreviewRate: string = '';
  @State fxPreviewDate: string = '';
  @State fxPreviewLoading: boolean = false;
  @Prop fxRates: FxRate[] = [];
  @State issue: string = '';
  @State saving: boolean = false;
  private fxNonce: number = 0;
  fetchRateForDate: (base: string, quote: string, date: string) => Promise<FxFetchResult | null> = async () => null;
  onSave: (change: SubscriptionEdit, iconFile: string) => Promise<void> = () => Promise.resolve();
  discardIcon: (filename: string) => void = () => {};
  onBackToTemplate: () => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.editorVisible = true;
    this.syncFromDraft();
  }

  aboutToDisappear(): void {
    this.editorVisible = false;
    this.iconRequest += 1;
    if (!this.saving) this.discardPendingIcon();
  }

  private discardPendingIcon(): void {
    if (this.pendingIcon) this.discardIcon(this.pendingIcon);
    this.pendingIcon = '';
  }

  private async selectIcon(): Promise<void> {
    if (this.pickingIcon || this.saving) return;
    const request = ++this.iconRequest;
    this.pickingIcon = true;
    this.issue = '';
    try {
      const chosen = await pickCustomIcon(this.filesDir);
      if (!chosen) return;
      if (!this.editorVisible || request !== this.iconRequest) {
        this.discardIcon(chosen);
        return;
      }
      this.discardPendingIcon();
      this.pendingIcon = chosen;
      this.iconFile = chosen;
    } catch (error) {
      if (this.editorVisible && request === this.iconRequest) {
        this.issue = error instanceof Error ? error.message : '无法读取所选图片，请选择另一张';
      }
    } finally {
      if (request === this.iconRequest) this.pickingIcon = false;
    }
  }

  private syncFromDraft(): void {
    this.iconRequest += 1;
    if (!this.saving) this.discardPendingIcon();
    this.pickingIcon = false;
    this.iconFile = this.draft.iconFile;
    this.name = this.draft.name;
    this.category = this.draft.category;
    this.status = this.draft.status;
    this.autoRenew = this.draft.autoRenew;
    this.billingZone = this.draft.billingZone || 'UTC';
    this.startDate = this.draft.existing ? this.draft.effective : (isValidLocalDate(this.draft.effective) ? this.draft.effective : this.today);
    this.renewal = this.draft.renewal;
    this.renewalAt = this.draft.renewalAt;
    this.deadline = this.draft.deadline;
    this.anchor = this.draft.anchor;
    this.amount = this.draft.amount;
    this.currency = this.draft.currency || 'USD';
    this.unit = this.draft.unit;
    this.interval = this.draft.interval || '1';
    this.effective = this.draft.effective;
    this.url = this.draft.url;
    this.remindDays = this.draft.offsets.trim()
      ? this.draft.offsets.split(/[,，]/).map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 0)
      : [];
    this.note = this.draft.note;
    this.cycleAutoHint = '';
    this.fxPreviewRate = '';
    this.fxPreviewDate = '';
    this.fxPreviewLoading = false;
    this.issue = '';
    this.saving = false;
    this.showAdvanced = Boolean(this.draft.renewalAt) || (this.draft.existing !== null && this.draft.status !== 'active');
    if (!this.draft.existing) {
      this.refreshFxPreview();
    }
  }

  private currencyList(): string[] {
    return CURRENCIES.includes(this.currency) ? CURRENCIES : [this.currency].concat(CURRENCIES);
  }

  private zoneList(): string[] {
    const base = listTimeZones();
    return base.includes(this.billingZone) ? base : [this.billingZone].concat(base);
  }

  private showAnchor(): boolean {
    return this.unit === 'month' || this.unit === 'year';
  }

  private effectiveAnchor(): number {
    if (!isValidLocalDate(this.renewal)) return 1;
    const p = parseLocalDate(this.renewal);
    const monthEnd = p.day === daysInMonth(p.year, p.month);
    if (!monthEnd) return p.day;
    const n = Number(this.anchor);
    return Math.min(31, Math.max(p.day, Number.isInteger(n) && n > 0 ? n : p.day));
  }

  private isRenewalMonthEnd(): boolean {
    if (!isValidLocalDate(this.renewal)) return false;
    const p = parseLocalDate(this.renewal);
    return p.day === daysInMonth(p.year, p.month);
  }

  private monthEndChoices(): number[] {
    if (!isValidLocalDate(this.renewal)) return [];
    const p = parseLocalDate(this.renewal);
    const list: number[] = [];
    for (let d = p.day; d <= 31; d++) list.push(d);
    return list;
  }

  private intervalNum(): number {
    const n = Number(this.interval);
    return Number.isInteger(n) && n >= 1 ? n : 0;
  }

  private isLongInterval(): boolean {
    const n = this.intervalNum();
    return (this.unit === 'month' && n > 12) || (this.unit === 'year' && n > 5) ||
      (this.unit === 'week' && n > 52) || (this.unit === 'day' && n > 365);
  }

  private previewDates(): string[] {
    const n = this.intervalNum();
    if (!isValidLocalDate(this.renewal) || n < 1 || n > 120) return [];
    try {
      return renewalSequence(this.renewal, {
        anchorDay: this.effectiveAnchor(),
        cycleUnit: this.unit,
        cycleInterval: n,
        monthEndPolicy: 'clamp_to_month_end'
      }, 3);
    } catch (_) {
      return [];
    }
  }

  private isPriceChanged(): boolean {
    if (!this.draft.existing || this.draft.origAmountMinor < 0) return false;
    const curMinor = parseMajorToMinor(this.amount.trim(), this.currency);
    return curMinor !== this.draft.origAmountMinor ||
      this.currency !== this.draft.origCurrency ||
      this.unit !== this.draft.origUnit ||
      Number(this.interval) !== this.draft.origInterval;
  }

  private refreshFxPreview(): void {
    const base = this.currency.trim().toUpperCase();
    const quote = this.displayCurrency.trim().toUpperCase();
    const dateStr = isValidLocalDate(this.startDate) ? this.startDate : this.today;
    this.fxNonce += 1;
    const reqNonce = this.fxNonce;
    if (!base || !quote || base === quote || !isValidLocalDate(dateStr)) {
      this.fxPreviewRate = '';
      this.fxPreviewDate = '';
      this.fxPreviewLoading = false;
      return;
    }
    if (STORE_OFFLINE) {
      this.fxPreviewRate = resolvedFxRate(this.fxRates, base, quote, this.today) ?? '';
      this.fxPreviewLoading = false;
      return;
    }
    this.fxPreviewLoading = true;
    this.fetchRateForDate(base, quote, dateStr).then((res: FxFetchResult | null) => {
      if (this.fxNonce !== reqNonce) return;
      this.fxPreviewLoading = false;
      if (res) {
        this.fxPreviewRate = res.rateDecimalStr;
        this.fxPreviewDate = res.rateDate;
      } else {
        this.fxPreviewRate = '';
        this.fxPreviewDate = '';
      }
    }).catch(() => {
      if (this.fxNonce !== reqNonce) return;
      this.fxPreviewLoading = false;
      this.fxPreviewRate = '';
      this.fxPreviewDate = '';
    });
  }

  private fxConvertedPreviewText(): string {
    if (!this.fxPreviewRate || this.currency === this.displayCurrency) return '';
    const minor = parseMajorToMinor(this.amount.trim(), this.currency);
    if (minor === null) return '';
    try {
      const converted = convertMinor(minor, this.currency, this.displayCurrency, this.fxPreviewRate);
      return ` ≈ ${formatMinor(converted, this.displayCurrency)}`;
    } catch (_) {
      return '';
    }
  }

  private offlineFxPreviewText(): string {
    if (!this.fxPreviewRate) return '暂缺汇率，请在设置中手动添加';
    const manual = selectRate(this.fxRates, this.currency, this.displayCurrency, this.today);
    const source = manual ? '手动汇率' : '内置参考汇率';
    return `${source}：1 ${this.currency} = ${this.fxPreviewRate} ${this.displayCurrency}${this.fxConvertedPreviewText()}。可在设置中修改。`;
  }

  private applyStartDate(nextStart: string): void {
    this.startDate = nextStart;
    if (isValidLocalDate(nextStart)) {
      if (isValidLocalDate(this.renewal) && this.renewal > nextStart) {
        const inferred = inferCycleFromDates(nextStart, this.renewal);
        if (inferred) {
          this.unit = inferred.cycleUnit;
          this.interval = String(inferred.cycleInterval);
          this.anchor = String(inferred.anchorDay);
          this.cycleAutoHint = `已按开始日与续费日自动算出：${fmtCycle(inferred.cycleUnit, inferred.cycleInterval)}（可手动修改）`;
        } else {
          this.cycleAutoHint = '';
        }
      } else {
        const n = this.intervalNum() >= 1 ? this.intervalNum() : 1;
        const nextRen = advanceRenewal(nextStart, {
          anchorDay: parseLocalDate(nextStart).day,
          cycleUnit: this.unit,
          cycleInterval: n,
          monthEndPolicy: 'clamp_to_month_end'
        });
        this.renewal = nextRen;
        this.anchor = String(parseLocalDate(nextStart).day);
        this.cycleAutoHint = '';
      }
      this.reconcileDeadline();
      this.issue = '';
    }
    if (!this.draft.existing) {
      this.refreshFxPreview();
    }
  }

  private applyRenewalDate(nextDate: string): void {
    const start = this.newSubscriptionStart();
    const issue = subscriptionDateIssue(nextDate, '', start);
    if (issue) {
      this.issue = issue;
      return;
    }
    this.renewal = nextDate;
    this.reconcileDeadline();
    this.issue = '';
    const inferred = start ? inferCycleFromDates(start, nextDate) : null;
    if (inferred) {
      this.unit = inferred.cycleUnit;
      this.interval = String(inferred.cycleInterval);
      this.anchor = String(inferred.anchorDay);
      this.cycleAutoHint = `已按开始日与续费日自动算出：${fmtCycle(inferred.cycleUnit, inferred.cycleInterval)}（可手动修改）`;
      return;
    }
    this.cycleAutoHint = '';
    const p = parseLocalDate(nextDate);
    const monthEnd = p.day === daysInMonth(p.year, p.month);
    if (!(monthEnd && Number(this.anchor) >= p.day)) {
      this.anchor = String(p.day);
    }
  }

  private newSubscriptionStart(): string | undefined {
    return !this.draft.existing && isValidLocalDate(this.startDate) ? this.startDate : undefined;
  }

  private reconcileDeadline(): void {
    if (!this.deadline) return;
    const start = this.newSubscriptionStart();
    if (start && this.deadline < start) this.deadline = start;
    if (isValidLocalDate(this.renewal) && this.deadline > this.renewal) this.deadline = this.renewal;
  }

  private applyDeadlineDate(nextDate: string): void {
    this.issue = subscriptionDateIssue(this.renewal, nextDate, this.newSubscriptionStart());
    if (!this.issue) this.deadline = nextDate;
  }

  private pickDate(current: string, onPicked: (date: string) => void, minDate?: string, maxDate?: string): void {
    const min = minDate && isValidLocalDate(minDate) ? dateObjFromLocal(minDate) : undefined;
    const max = maxDate && isValidLocalDate(maxDate) ? dateObjFromLocal(maxDate) : undefined;
    const start = min ?? new Date(Math.min(2020, max?.getFullYear() ?? 2020), 0, 1);
    const end = max ?? new Date(Math.max(2035, min?.getFullYear() ?? 2035), 11, 31);
    if (start > end) {
      this.issue = '没有可选日期，请先检查开始日期与下次续费日';
      return;
    }
    const selected = dateObjFromLocal(current || this.today);
    this.getUIContext().showDatePickerDialog({
      start: start,
      end: end,
      selected: selected < start ? start : (selected > end ? end : selected),
      enableHapticFeedback: isHapticsEnabled(),
      onDateAccept: (value: Date) => {
        onPicked(localFromDateObj(value));
      }
    });
  }

  private toggleRemind(day: number): void {
    if (this.remindDays.includes(day)) {
      this.remindDays = this.remindDays.filter((x) => x !== day);
    } else {
      this.remindDays = this.remindDays.concat([day]).sort((a, b) => b - a);
    }
  }

  private headerTitle(): string {
    if (this.draft.existing) return `编辑 · ${this.draft.existing.name}`;
    if (this.draft.templateName) return `新增 · ${this.draft.templateName}`;
    return '新增订阅';
  }

  private async submit(): Promise<void> {
    if (this.saving || this.pickingIcon) return;
    this.issue = '';
    this.saving = true;
    try {
      const assembled: EditDraft = {
        existing: this.draft.existing,
        iconFile: this.iconFile,
        templateName: this.draft.templateName,
        templateHasRefPrice: this.draft.templateHasRefPrice,
        name: this.name,
        category: this.category,
        status: this.status,
        autoRenew: this.autoRenew,
        billingZone: this.billingZone,
        renewal: this.renewal,
        renewalAt: this.renewalAt,
        deadline: this.deadline,
        anchor: String(this.effectiveAnchor()),
        amount: this.amount,
        currency: this.currency,
        unit: this.unit,
        interval: this.interval,
        effective: this.draft.existing ? this.effective : this.startDate,
        url: this.url,
        offsets: this.remindDays.join(', '),
        note: this.note,
        origAmountMinor: this.draft.origAmountMinor,
        origCurrency: this.draft.origCurrency,
        origUnit: this.draft.origUnit,
        origInterval: this.draft.origInterval
      };
      const next = translateDraft(assembled);
      await this.onSave(next, assembled.iconFile);
      this.pendingIcon = '';
    } catch (error) {
      this.issue = (error as Error).message || '保存失败，请检查输入后重试';
    } finally {
      if (!this.editorVisible) this.discardPendingIcon();
      this.saving = false;
    }
  }

  build() {
    Column() {
      // Sticky header
      Row({ space: 6 }) {
        if (this.canBackToTemplate && !this.draft.existing) {
          Row({ space: 3 }) {
            SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(15).fontColor([this.palette.textSecondary])
            Text('模板').fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary)
          }
          .padding({ left: 8, right: 10, top: 6, bottom: 6 })
          .backgroundColor(this.palette.bgSubtle)
          .borderRadius(Radius.full)
          .opacity(this.saving ? 0.4 : 1)
          .onClick(() => { if (!this.saving) this.onBackToTemplate(); })
        }
        Text(this.headerTitle())
          .fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([this.palette.textSecondary])
        }
        .width(34).height(34).borderRadius(17).backgroundColor(this.palette.bgSubtle)
        .opacity(this.saving ? 0.4 : 1)
        .onClick(() => { if (!this.saving) this.onClose(); })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({ left: Spacing.pageX, right: Spacing.pageX, top: 14, bottom: 10 })

      // Scrollable form body
      Scroll() {
        Column({ space: 16 }) {
          Row({ space: 10 }) {
            SubscriptionIcon({ name: this.name, category: this.category, palette: this.palette,
              imageUri: customIconUri(this.filesDir, this.iconFile) })
            Text('订阅图标').fontSize(caption.size).fontColor(this.palette.textSecondary).layoutWeight(1)
            if (this.iconFile) {
              Button('清除', { type: ButtonType.Normal })
                .height(32).fontSize(caption.size).fontColor(this.palette.textSecondary)
                .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
                .enabled(!this.pickingIcon && !this.saving)
                .onClick(() => { this.discardPendingIcon(); this.iconFile = ''; this.issue = ''; })
            }
            Button(this.pickingIcon ? '读取中…' : (this.iconFile ? '更换图片' : '选择图片'), { type: ButtonType.Normal })
              .height(32).fontSize(caption.size).fontColor(this.palette.textPrimary)
              .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
              .enabled(!this.pickingIcon && !this.saving).onClick(() => { this.selectIcon(); })
          }.width('100%')

          // 1. Name
          Column({ space: 6 }) {
            Text('名称').fontSize(caption.size).fontColor(this.palette.textSecondary)
            TextInput({ text: this.name, placeholder: '如 Claude Pro' })
              .height(44).fontSize(body.size).fontColor(this.palette.textPrimary).placeholderColor(this.palette.textMuted)
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
              .maxLength(80)
              .onChange((v: string) => { this.name = v; })
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 2. Amount + Currency (Claude 2-col grid)
          Row({ space: 8 }) {
            Column({ space: 6 }) {
              Text('金额').fontSize(caption.size).fontColor(this.palette.textSecondary)
              TextInput({ text: this.amount, placeholder: '0.00' })
                .type(InputType.NUMBER_DECIMAL)
                .height(44).fontSize(body.size).fontColor(this.palette.textPrimary).placeholderColor(this.palette.textMuted)
                .backgroundColor(this.palette.bgSurface)
                .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                .maxLength(24)
                .onChange((v: string) => { this.amount = v; })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)

            Column({ space: 6 }) {
              Text('币种').fontSize(caption.size).fontColor(this.palette.textSecondary)
              Select(this.currencyList().map((c): SelectOption => ({ value: c })))
                .selected(Math.max(0, this.currencyList().indexOf(this.currency)))
                .value(this.currency)
                .height(44).width(98)
                .font({ size: body.size }).fontColor(this.palette.textPrimary)
                .backgroundColor(this.palette.bgSurface)
                .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                .onSelect((i: number) => {
                  this.currency = this.currencyList()[i];
                  if (!this.draft.existing) this.refreshFxPreview();
                })
            }.alignItems(HorizontalAlign.Start)
          }.width('100%')

          if (this.draft.templateHasRefPrice) {
            Text('参考价，以实际账单为准')
              .fontSize(caption.size).fontColor(this.palette.textMuted).margin({ top: -10 })
          }

          if (!this.draft.existing && this.currency !== this.displayCurrency) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.swap')).fontSize(13).fontColor([this.palette.textSecondary])
              Text(STORE_OFFLINE ? this.offlineFxPreviewText() : this.fxPreviewLoading
                ? `正在获取 ${this.startDate || this.today} 开通日汇率…`
                : (this.fxPreviewRate
                  ? `开通日（${this.fxPreviewDate}）参考汇率：1 ${this.currency} = ${this.fxPreviewRate} ${this.displayCurrency}${this.fxConvertedPreviewText()}`
                  : `保存时将自动查询 ${this.startDate || this.today} 的 ${this.currency}→${this.displayCurrency} 汇率`))
                .fontSize(micro.size).fontColor(this.fxPreviewRate ? this.palette.textSecondary : this.palette.textMuted)
                .fontFeature('tnum 1').layoutWeight(1)
            }
            .width('100%').padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
            .alignItems(VerticalAlign.Center)
          }

          // 3. Start Date (for new subs) + Next Renewal Date
          if (!this.draft.existing) {
            Column({ space: 6 }) {
              Text('开始日期（开通日）').fontSize(caption.size).fontColor(this.palette.textSecondary)
              Row() {
                Text(this.startDate ? `${this.startDate}（${fmtDateShort(this.startDate, this.today)}）` : '选择开始日期')
                  .fontSize(body.size).fontColor(this.palette.textPrimary).fontFeature('tnum 1').layoutWeight(1)
                SymbolGlyph($r('sys.symbol.calendar')).fontSize(16).fontColor([this.palette.textMuted])
              }
              .width('100%').height(44).padding({ left: 12, right: 12 })
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
              .onClick(() => this.pickDate(this.startDate || this.today, (d) => this.applyStartDate(d)))
              Text(STORE_OFFLINE ? '配合下方「下次续费日」自动算出扣费周期。' :
                '配合下方「下次续费日」自动算出扣费周期，外币订阅也将按此日期自动查汇率。')
                .fontSize(micro.size).fontColor(this.palette.textMuted)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }

          Column({ space: 6 }) {
            Text('下次续费日').fontSize(caption.size).fontColor(this.palette.textSecondary)
            Row() {
              Text(this.renewal ? `${this.renewal}（${fmtDateShort(this.renewal, this.today)}）` : '选择日期')
                .fontSize(body.size).fontColor(this.palette.textPrimary).fontFeature('tnum 1').layoutWeight(1)
              SymbolGlyph($r('sys.symbol.calendar')).fontSize(16).fontColor([this.palette.textMuted])
            }
            .width('100%').height(44).padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.bgSurface)
            .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
            .onClick(() => {
              const start = this.newSubscriptionStart();
              this.pickDate(this.renewal, (d) => this.applyRenewalDate(d), start ? addDays(start, 1) : undefined);
            })
            .id('subscription-renewal-date')
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 4. Interval + Cycle unit (auto-inferred from start & renewal, freely editable)
          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Column({ space: 6 }) {
                Text('扣费间隔').fontSize(caption.size).fontColor(this.palette.textSecondary)
                TextInput({ text: this.interval, placeholder: '1' })
                  .type(InputType.Number)
                  .height(44).width(88).fontSize(body.size).fontColor(this.palette.textPrimary)
                  .backgroundColor(this.palette.bgSurface)
                  .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                  .maxLength(3)
                  .onChange((v: string) => {
                    this.interval = v.replace(/\D/g, '');
                    this.cycleAutoHint = '';
                  })
              }.alignItems(HorizontalAlign.Start)

              Column({ space: 6 }) {
                Text('周期').fontSize(caption.size).fontColor(this.palette.textSecondary)
                Select(CYCLE_LABELS.map((c): SelectOption => ({ value: c })))
                  .selected(Math.max(0, CYCLE_UNITS.indexOf(this.unit)))
                  .value(CYCLE_LABELS[Math.max(0, CYCLE_UNITS.indexOf(this.unit))])
                  .height(44).width('100%')
                  .font({ size: body.size }).fontColor(this.palette.textPrimary)
                  .backgroundColor(this.palette.bgSurface)
                  .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                  .onSelect((i: number) => {
                    this.unit = CYCLE_UNITS[i];
                    this.cycleAutoHint = '';
                  })
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            }.width('100%')

            if (this.cycleAutoHint.length > 0) {
              Text(this.cycleAutoHint)
                .fontSize(caption.size).fontColor(this.palette.statusPositive)
            } else if (this.intervalNum() >= 1) {
              Text(fmtCycle(this.unit, this.intervalNum()) + '扣一次' +
                (this.isLongInterval() ? '。间隔较长，请确认；按天计费请把周期改为「天」' : ''))
                .fontSize(caption.size)
                .fontColor(this.isLongInterval() ? this.palette.statusWarning : this.palette.textMuted)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)

          // Optional: price effective date only when editing & price changed
          if (this.isPriceChanged()) {
            Column({ space: 6 }) {
              Text('新价格生效日').fontSize(caption.size).fontColor(this.palette.textSecondary)
              Row() {
                Text(this.effective || '选择日期').fontSize(body.size).fontColor(this.palette.textPrimary).fontFeature('tnum 1').layoutWeight(1)
                SymbolGlyph($r('sys.symbol.calendar')).fontSize(16).fontColor([this.palette.textMuted])
              }
              .width('100%').height(44).padding({ left: 12, right: 12 })
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
              .onClick(() => this.pickDate(this.effective, (d) => { this.effective = d; }))
              Text('价格变更会新增一条价格版本，历史扣款按旧价格计算。').fontSize(micro.size).fontColor(this.palette.textMuted)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }

          // Live Billing Cycle Preview Box (matching Claude's bg-subtle card!)
          if (isValidLocalDate(this.renewal)) {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.calendar_badge_clock'))
                  .fontSize(16).fontColor([this.palette.textSecondary]).margin({ top: 2 })
                Column({ space: 3 }) {
                  Text(this.showAnchor()
                    ? (this.unit === 'year'
                      ? `每${this.intervalNum() > 1 ? ` ${this.intervalNum()} ` : ''}年 ${parseLocalDate(this.renewal).month}月${this.effectiveAnchor()}日扣款`
                      : `${this.intervalNum() > 1 ? `每 ${this.intervalNum()} 个月的` : '每月'} ${this.effectiveAnchor()} 日扣款`)
                    : `${fmtCycle(this.unit, this.intervalNum() || 1)}扣款`)
                    .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).fontFeature('tnum 1')
                  if (this.previewDates().length > 0) {
                    Text('之后：' + this.previewDates().map((x) => fmtDateShort(x, this.today)).join(' · '))
                      .fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
                  }
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }.width('100%').alignItems(VerticalAlign.Top)

              if (this.showAnchor() && this.isRenewalMonthEnd()) {
                Column({ space: 6 }) {
                  Divider().color(this.palette.borderDefault).strokeWidth(0.8)
                  Text('这是月末日期。原本是每月几号扣款？').fontSize(caption.size).fontColor(this.palette.textSecondary)
                  Flex({ wrap: FlexWrap.Wrap }) {
                    ForEach(this.monthEndChoices(), (dayNum: number) => {
                      Text(`${dayNum} 日`)
                        .fontSize(caption.size)
                        .fontColor(this.effectiveAnchor() === dayNum ? this.palette.accentOnPrimary : this.palette.textSecondary)
                        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                        .margin({ right: 6, bottom: 6 })
                        .backgroundColor(this.effectiveAnchor() === dayNum ? this.palette.accentPrimary : this.palette.bgSurface)
                        .border({ width: 1, color: this.effectiveAnchor() === dayNum ? this.palette.accentPrimary : this.palette.borderDefault, radius: Radius.full })
                        .onClick(() => { this.anchor = String(dayNum); })
                    }, (dayNum: number) => String(dayNum))
                  }
                }.width('100%').alignItems(HorizontalAlign.Start)
              }

              if (this.showAnchor()) {
                Text('短月自动截断至月末，下月回到锚定日（如 31 日：1月31日 → 2月28日 → 3月31日）。')
                  .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted)
              }
            }
            .width('100%').padding(12).borderRadius(Radius.md).backgroundColor(this.palette.bgSubtle)
            .alignItems(HorizontalAlign.Start)
          }

          // 5. Billing Zone Picker
          Column({ space: 6 }) {
            Text('账单时区').fontSize(caption.size).fontColor(this.palette.textSecondary)
            Select(this.zoneList().map((z): SelectOption => ({ value: z })))
              .selected(Math.max(0, this.zoneList().indexOf(this.billingZone)))
              .value(this.billingZone)
              .height(44).width('100%')
              .font({ size: body.size }).fontColor(this.palette.textPrimary)
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
              .onSelect((i: number) => { this.billingZone = this.zoneList()[i]; })
            Text('服务商按哪个时区的日期扣款，与展示时区无关。').fontSize(micro.size).fontColor(this.palette.textMuted)
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 6. Auto-renew Switch
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text('自动续费').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text('关闭后不计入「未来 30 天预计扣款」').fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Toggle({ type: ToggleType.Switch, isOn: this.autoRenew })
              .selectedColor(this.palette.accentPrimary)
              .onChange((v: boolean) => { this.autoRenew = v; })
          }.width('100%').padding({ top: 2, bottom: 2 })

          // 7. Cancel-by Deadline + Quick Chips
          Column({ space: 6 }) {
            Text('最后可取消日').fontSize(caption.size).fontColor(this.palette.textSecondary)
            Row() {
              Text(this.deadline ? `${this.deadline}（${fmtDateShort(this.deadline, this.today)}）` : '未设置（显示为截止日未知）')
                .fontSize(body.size)
                .fontColor(this.deadline ? this.palette.textPrimary : this.palette.textMuted)
                .fontFeature('tnum 1').layoutWeight(1)
              SymbolGlyph($r('sys.symbol.calendar')).fontSize(16).fontColor([this.palette.textMuted])
            }
            .width('100%').height(44).padding({ left: 12, right: 12 })
            .backgroundColor(this.palette.bgSurface)
            .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
            .onClick(() => this.pickDate(this.deadline || this.renewal, (d) => this.applyDeadlineDate(d),
              this.newSubscriptionStart(), this.renewal))
            .id('subscription-cancel-date')

            Row({ space: 8 }) {
              Text('续费前 1 天')
                .fontSize(caption.size).fontColor(this.palette.textSecondary)
                .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                .backgroundColor(this.palette.bgSurface)
                .border({ width: 1, color: this.palette.borderDefault, radius: Radius.full })
                .onClick(() => {
                  if (isValidLocalDate(this.renewal)) this.applyDeadlineDate(addDays(this.renewal, -1));
                })
              Text('续费当天')
                .fontSize(caption.size).fontColor(this.palette.textSecondary)
                .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                .backgroundColor(this.palette.bgSurface)
                .border({ width: 1, color: this.palette.borderDefault, radius: Radius.full })
                .onClick(() => {
                  if (isValidLocalDate(this.renewal)) this.applyDeadlineDate(this.renewal);
                })
              if (this.deadline.length > 0) {
                Text('清除')
                  .fontSize(caption.size).fontColor(this.palette.textMuted)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .backgroundColor(this.palette.bgSubtle)
                  .borderRadius(Radius.full)
                  .onClick(() => { this.deadline = ''; this.issue = ''; })
              }
            }
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 8. Cancel URL
          Column({ space: 6 }) {
            Text('退订入口链接').fontSize(caption.size).fontColor(this.palette.textSecondary)
            TextInput({ text: this.url, placeholder: 'https://' })
              .type(InputType.URL)
              .height(44).fontSize(body.size).fontColor(this.palette.textPrimary).placeholderColor(this.palette.textMuted)
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
              .maxLength(1024)
              .onChange((v: string) => { this.url = v; })
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 9. Reminder Offsets Chips
          Column({ space: 6 }) {
            Text('提前提醒').fontSize(caption.size).fontColor(this.palette.textSecondary)
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(REMIND_CHOICES, (day: number) => {
                Text(day === 0 ? '当天' : `提前 ${day} 天`)
                  .fontSize(caption.size)
                  .fontColor(this.remindDays.includes(day) ? this.palette.accentOnPrimary : this.palette.textSecondary)
                  .padding({ left: 12, right: 12, top: 7, bottom: 7 })
                  .margin({ right: 8, bottom: 6 })
                  .backgroundColor(this.remindDays.includes(day) ? this.palette.accentPrimary : this.palette.bgSurface)
                  .border({ width: 1, color: this.remindDays.includes(day) ? this.palette.accentPrimary : this.palette.borderDefault, radius: Radius.full })
                  .onClick(() => this.toggleRemind(day))
              }, (day: number) => `${day}:${this.remindDays.includes(day) ? '1' : '0'}`)
            }
            Text(this.remindDays.length === 0 ? '不提醒' : '提醒时间：展示时区 09:00')
              .fontSize(micro.size).fontColor(this.palette.textMuted)
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 10. Category Chips
          Column({ space: 6 }) {
            Text('分类').fontSize(caption.size).fontColor(this.palette.textSecondary)
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(CATEGORIES, (cat: SubscriptionCategory, idx: number) => {
                Text(CATEGORY_LABELS[idx])
                  .fontSize(caption.size)
                  .fontColor(this.category === cat ? this.palette.accentOnPrimary : this.palette.textSecondary)
                  .padding({ left: 12, right: 12, top: 7, bottom: 7 })
                  .margin({ right: 8, bottom: 6 })
                  .backgroundColor(this.category === cat ? this.palette.accentPrimary : this.palette.bgSurface)
                  .border({ width: 1, color: this.category === cat ? this.palette.accentPrimary : this.palette.borderDefault, radius: Radius.full })
                  .onClick(() => { this.category = cat; })
              }, (cat: SubscriptionCategory) => `${cat}:${this.category === cat ? '1' : '0'}`)
            }
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 11. Notes
          Column({ space: 6 }) {
            Text('备注').fontSize(caption.size).fontColor(this.palette.textSecondary)
            TextArea({ text: this.note, placeholder: '选填' })
              .height(84).fontSize(body.size).fontColor(this.palette.textPrimary).placeholderColor(this.palette.textMuted)
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
              .maxLength(4000)
              .onChange((v: string) => { this.note = v; })
            Text('请勿填写 API Key 等凭据；导出备份时会自动移除疑似密钥。')
              .fontSize(micro.size).fontColor(this.palette.textMuted)
          }.width('100%').alignItems(HorizontalAlign.Start)

          // 12. Collapsible Advanced Section (Status / Exact UTC time)
          Column({ space: 10 }) {
            Row() {
              Text('高级选项（状态 / 精确扣款时刻）').fontSize(caption.size).fontColor(this.palette.textSecondary).layoutWeight(1)
              SymbolGlyph(this.showAdvanced ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                .fontSize(14).fontColor([this.palette.textMuted])
            }
            .width('100%').padding({ top: 4, bottom: 4 })
            .onClick(() => { this.showAdvanced = !this.showAdvanced; })

            if (this.showAdvanced) {
              Column({ space: 12 }) {
                Column({ space: 6 }) {
                  Text('订阅状态').fontSize(caption.size).fontColor(this.palette.textSecondary)
                  Select(STATUS_LABELS.map((s): SelectOption => ({ value: s })))
                    .selected(Math.max(0, STATUSES.indexOf(this.status)))
                    .value(STATUS_LABELS[Math.max(0, STATUSES.indexOf(this.status))])
                    .height(44).width('100%')
                    .font({ size: body.size }).fontColor(this.palette.textPrimary)
                    .backgroundColor(this.palette.bgSurface)
                    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                    .onSelect((i: number) => { this.status = STATUSES[i]; })
                }.width('100%').alignItems(HorizontalAlign.Start)

                Column({ space: 6 }) {
                  Text('精确扣款时刻（选填）').fontSize(caption.size).fontColor(this.palette.textSecondary)
                  TextInput({ text: this.renewalAt, placeholder: 'ISO-8601 UTC，如 2026-12-01T08:00:00Z' })
                    .height(44).fontSize(body.size).fontColor(this.palette.textPrimary).placeholderColor(this.palette.textMuted)
                    .backgroundColor(this.palette.bgSurface)
                    .border({ width: 1, color: this.palette.borderDefault, radius: Radius.md })
                    .maxLength(40)
                    .onChange((v: string) => { this.renewalAt = v; })
                }.width('100%').alignItems(HorizontalAlign.Start)
              }
            }
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: Spacing.pageX, right: Spacing.pageX, top: 4, bottom: 20 })
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)

      // Pinned Footer (Always visible! Exact Claude pattern)
      Column({ space: 8 }) {
        if (this.issue.length > 0) {
          Text(this.issue)
            .fontSize(caption.size).fontColor(this.palette.statusDanger)
            .width('100%')
        }
        Button(this.saving ? '正在保存…' : (this.draft.existing ? '保存' : '添加订阅'), { type: ButtonType.Normal })
          .width('100%').height(46)
          .fontSize(body.size).fontWeight(FontWeight.Medium)
          .fontColor(this.palette.accentOnPrimary)
          .backgroundColor(this.palette.accentPrimary)
          .borderRadius(Radius.md)
          .enabled(!this.saving && !this.pickingIcon)
          .onClick(() => { this.submit(); })
      }
      .width('100%')
      .padding({ left: Spacing.pageX, right: Spacing.pageX, top: 12, bottom: 20 })
      .backgroundColor(this.palette.bgElevated)
      .border({ width: { top: 0.8 }, color: this.palette.borderDefault })
    }
    .width('100%').height('100%').backgroundColor(this.palette.bgElevated)
  }
}
