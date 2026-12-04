import { EDITION_NAME, STORE_OFFLINE } from '../core/edition';
import { LegalDocumentId, offlineLegalDocument } from '../core/legalConsent';
import { OfflineFxSettings } from '../components/OfflineFxSettings';
import {
  WIDGET_GRID_GAP, widgetGridHeight, widgetGridY, widgetPreviewScale, widgetPreviewSize, widgetPreviewStyles
} from '../core/widgetPreview';
import { Layouts, LayoutSurface, QuotaLayout, layoutFor, layoutsSummary, sanitizeLayouts } from '../core/layouts';
import { Ledger, WidgetLayout, WidgetStyle } from '../data/Store';
import {
  FxRate, HarmonyFeatureFlags, ReminderSchedule, Subscription, WidgetSnapshot, normalizeHarmonyFeatures
} from '../core/types';
import { QUOTA_REFRESH_MINUTES, normalizeQuotaRefreshMin } from '../core/widgetConfig';
import { RelayConnectionState, relayCoverageLabel, relaySourceNotice, relayStatusLabel, relaySyncErrorMessage } from '../core/relayParse';
import { formatUtcOffset, listTimeZones } from '../core/timezone';
import { SEASONS, Season, seasonLabel } from '../core/season';
import {
  ANNOUNCEMENTS, Announcement, TEMPLATE_IMPORTANT, pendingAnnouncement, sortedAnnouncements
} from '../core/popups';
import { emptyNativeSyncStatus, NativeSyncStatus, PermissionState } from '../platform/NativeReminders';
import { hapticTap } from '../platform/Haptics';
import { probeImmersiveMaterial } from '../platform/HarmonyFeatures';
import {
  Palette, LIGHT, Radius, Spacing, ThemeMode, body, caption, cardTitle, medium2x4, micro, small2x2
} from '../theme/Tokens';
import { HeaderArt, SeasonSketch } from '../components/HeaderArt';
import { ReminderPopupCardModel } from '../components/PopupModal';
import {
  IconTile, NoticeBox, SegmentedBar, SegmentedOption, StatusBadge, cardShadow, fmtDateShort,
  fmtInstantShort, line
} from '../components/Ui';
import { WIDGET_STYLE_LIST, WidgetFace, WidgetStyleMeta, emptySnapshot } from '../components/WidgetFace';

export type SettingsPanel = '' | 'harmony' | 'reminders' | 'widgets' | 'layouts' | 'announcements' | 'relay' | 'reset' | 'fx';

/** A card placed on the home screen, with what it shows (built by the page from the ledger). */
export interface PlacedWidgetView {
  formId: string;
  layout: WidgetLayout;
  /** The design it shows: its own setting, else the one it was added with. */
  style: WidgetStyle;
  /** The subscriptions it counts; null = all of them. */
  ids: string[] | null;
  snapshot: WidgetSnapshot;
  scope: string;
  scopeMissing: boolean;
}

interface GridSpot {
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
}

/**
 * Places cards on a two-column grid of 2×1 rows, as a phone home screen does: a 2×1 takes one
 * row, a 2×2 two rows, a 2×4 two rows across both columns. Cards keep their order; a gap stays
 * a gap instead of being filled by a later card.
 */
function placeHomeGrid(layouts: WidgetLayout[]): GridSpot[] {
  const taken = new Set<string>();
  const fits = (row: number, col: number, rows: number, cols: number): boolean => {
    if (col + cols > 2) return false;
    for (let r = row; r < row + rows; r++) {
      for (let c = col; c < col + cols; c++) {
        if (taken.has(`${r}:${c}`)) return false;
      }
    }
    return true;
  };
  const out: GridSpot[] = [];
  let row = 0;
  let col = 0;
  for (const layout of layouts) {
    const cols = layout === 'medium' ? 2 : 1;
    const rows = layout === 'compact' ? 1 : 2;
    while (!fits(row, col, rows, cols)) {
      col += 1;
      if (col + cols > 2) {
        col = 0;
        row += 1;
      }
    }
    for (let r = row; r < row + rows; r++) {
      for (let c = col; c < col + cols; c++) taken.add(`${r}:${c}`);
    }
    out.push({ col: col, row: row, colSpan: cols, rowSpan: rows });
    col += cols;
  }
  return out;
}

function sizeLabel(layout: WidgetLayout): string {
  return layout === 'compact' ? '2×1' : layout === 'medium' ? '2×4' : '2×2';
}
const DISPLAY_STYLE_OPTIONS: SegmentedOption[] = [
  { value: 'bars', label: '长条' }, { value: 'cards', label: '卡片' }
];
const LAYOUT_PRESETS: QuotaLayout[] = ['bars', 'cards'];
interface LayoutOption {
  surface: LayoutSurface;
  label: string;
  detail: string;
}
const LAYOUT_OPTIONS: LayoutOption[] = [
  { surface: 'today', label: '概览', detail: '套餐额度' },
  { surface: 'subs', label: '订阅', detail: '订阅列表' },
  { surface: 'usage', label: '用量', detail: '剩余额度' },
  { surface: 'widgets', label: '桌面小组件', detail: '额度小组件' }
];
const VISIBLE_LAYOUT_OPTIONS = STORE_OFFLINE ? LAYOUT_OPTIONS.filter((row) => row.surface === 'subs') : LAYOUT_OPTIONS;

const WIDGET_SIZE_OPTIONS: SegmentedOption[] = [
  { value: 'compact', label: '2×1' }, { value: 'small', label: '2×2' }, { value: 'medium', label: '2×4' }
];

function refreshLabel(min: number): string {
  return min === 0 ? '仅打开/切回时' : `每 ${min} 分钟`;
}

interface ReminderPreviewSample {
  label: string;
  icon: Resource;
  card: ReminderPopupCardModel;
}

const REMINDER_PREVIEW_SAMPLES: ReminderPreviewSample[] = [
  {
    label: '提醒 · 取消截止',
    icon: $r('sys.symbol.hourglass'),
    card: {
      icon: $r('sys.symbol.hourglass'),
      tone: 'warning',
      eyebrow: '取消截止 · 明天',
      title: 'Cursor Pro 明天是最后取消日',
      detail: '不取消将于 11月29日 续费 $20.00',
      hasBar: false,
      barRatio: 0,
      barTone: 'warning',
      primaryLabel: '去取消',
      primaryExternal: false,
      secondaryLabel: '留用',
      canSnooze: true,
      position: '1 / 3'
    }
  },
  {
    label: '提醒 · 续费',
    icon: $r('sys.symbol.calendar'),
    card: {
      icon: $r('sys.symbol.calendar'),
      tone: 'neutral',
      eyebrow: '续费 · 3 天后',
      title: 'Claude Max 3 天后续费',
      detail: '12月2日 预计扣款 $100.00',
      hasBar: false,
      barRatio: 0,
      barTone: 'neutral',
      primaryLabel: '知道了',
      primaryExternal: false,
      secondaryLabel: '查看订阅',
      canSnooze: true,
      position: '2 / 3'
    }
  },
  {
    label: '提醒 · 套餐额度',
    icon: $r('sys.symbol.waveform_path_ecg_square'),
    card: {
      icon: $r('sys.symbol.waveform_path_ecg_square'),
      tone: 'warning',
      eyebrow: '套餐额度 · 本周',
      title: 'ChatGPT Plus 照现在速度明天用完',
      detail: '本周还剩 18% · 周日 10:00 重置',
      hasBar: true,
      barRatio: 0.18,
      barTone: 'warning',
      primaryLabel: '查看额度',
      primaryExternal: false,
      secondaryLabel: '知道了',
      canSnooze: false,
      position: '3 / 3'
    }
  }
];

const THEME_KEYS: ThemeMode[] = ['system', 'light', 'dark'];
const THEME_LABELS: string[] = ['跟随系统', '浅色', '深色'];
const PREVIEW_WIDGET_STYLES = widgetPreviewStyles();
const WIDGET_STYLE_OPTIONS: SegmentedOption[] = WIDGET_STYLE_LIST.filter((w) => PREVIEW_WIDGET_STYLES.includes(w.key))
  .map((w: WidgetStyleMeta): SegmentedOption => ({ value: w.key, label: w.name }));
const CURRENCIES = ['CNY', 'USD', 'EUR', 'JPY', 'HKD', 'GBP', 'SGD', 'TWD', 'KRW', 'CAD', 'AUD'];

function permissionSummary(enabled: boolean, p: PermissionState): string {
  if (!enabled) return '未开启';
  if (p === 'calendar') return '系统日历已开';
  if (p === 'denied') return '待授权';
  return '仅应用内';
}

function permissionDetail(enabled: boolean, p: PermissionState): string {
  if (!enabled) return '已关闭 · 仅应用内提醒队列';
  if (p === 'calendar') return `自动同步至「${EDITION_NAME} 订阅提醒」日历`;
  if (p === 'denied') return '待授权日历权限 · 授权后自动同步';
  return '系统日历暂不可用 · 稍后自动重试';
}

function backendLabel(row: ReminderSchedule): string {
  if (row.status === 'scheduled' && row.backend === 'calendar_fallback') return '系统日历';
  if (row.status === 'scheduled' && row.backend === 'native_reminder') return '代理提醒';
  if (row.status === 'failed') return '写入失败';
  return '仅应用内';
}

function themeLabel(mode: ThemeMode): string {
  if (mode === 'light') return '浅色';
  if (mode === 'dark') return '深色';
  return '跟随系统';
}

@Component
struct ScaledWidgetPreview {
  @Prop snapshot: WidgetSnapshot;
  @Prop layout: WidgetLayout = 'small';
  @Prop variant: WidgetStyle = 'summary';
  @Prop quotaLayout: QuotaLayout = 'bars';
  @Prop palette: Palette = LIGHT;
  @Prop previewScale: number = 1;
  @Prop simulateStale: boolean = false;
  @Prop seasonOverride: string = '';

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        WidgetFace({
          snapshot: this.snapshot,
          palette: this.palette,
          layout: this.layout,
          variant: this.variant,
          quotaLayout: this.quotaLayout,
          stale: this.simulateStale,
          reserveRefreshCorner: this.layout === 'compact' && (this.simulateStale || this.snapshot.stale),
          preview: true,
          seasonOverride: this.seasonOverride
        })
      }
      .width(widgetPreviewSize(this.layout).width)
      .height(widgetPreviewSize(this.layout).height)
      .position({ x: 0, y: 0 })
      .scale({ x: this.previewScale, y: this.previewScale, centerX: 0, centerY: 0 })
    }
    .width(widgetPreviewSize(this.layout).width * this.previewScale)
    .height(widgetPreviewSize(this.layout).height * this.previewScale)
  }
}

@Component
export struct Settings {
  @Prop palette: Palette = LIGHT;
  @Prop value: Ledger;
  @Prop snapshot: WidgetSnapshot;
  @Prop today: string = '';
  @Prop reminderSync: NativeSyncStatus = emptyNativeSyncStatus();
  @Prop reminderBusy: boolean = false;
  @Prop widgetCount: number = 0;
  @Prop layouts: Layouts = sanitizeLayouts();
  @Prop panel: SettingsPanel = '';
  @Prop season: Season = 'winter';
  @Prop dateSeason: Season = 'winter';
  @Prop seasonPreview: string = '';
  @State staleDemo: boolean = false;
  @State relay: string = '';
  @State relayError: string = '';
  @State relayPairCode: string = '';
  @State relayPairing: boolean = false;
  @State usageToggleRevision: number = 0;
  @Prop relayState: RelayConnectionState | null = null;
  @Prop relayRefreshing: boolean = false;
  @Prop @Watch('updateGridSpots') placed: PlacedWidgetView[] = [];
  @Prop upcomingReminders: ReminderSchedule[] = [];
  @State gridSpots: GridSpot[] = [];
  /** Subscriptions that have plan-limit readings (marks「无额度数据」in the card editor). */
  @Prop quotaSubIds: string[] = [];
  @State gridWidth: number = 0;
  @State editorPreviewWidth: number = 0;
  @State gridRows: number = 0;
  @State editorOpen: boolean = false;
  @State editorNew: boolean = false;
  @State editorFormId: string = '';
  @State editorLayout: WidgetLayout = 'small';
  @State editorStyle: WidgetStyle = 'countdown';
  @State editorAll: boolean = true;
  @State editorPicked: string[] = [];
  @State editorPreview: WidgetSnapshot = emptySnapshot();
  setLayout: (layout: QuotaLayout, surface?: LayoutSurface) => void = () => {};
  setUsageEnabled: (enabled: boolean) => void = () => {};
  openUsageGuide: () => void = () => {};
  onPanelChange: (next: SettingsPanel) => void = () => {};
  onSeasonPreviewChange: (next: Season | null) => void = () => {};
  onPreviewReminder: (card: ReminderPopupCardModel) => void = () => {};
  onPreviewAnnouncement: (item: Announcement) => void = () => {};
  changeFxRate: (previous: FxRate | null, next: FxRate | null) => Promise<void> = async () => {};
  resetFxRates: () => Promise<void> = async () => {};
  settingsChange: (currency: string, zone: string) => void = () => {};
  setTheme: (theme: ThemeMode) => void = () => {};
  setHaptics: (enabled: boolean) => void = () => {};
  setHarmonyFeatures: (patch: Partial<HarmonyFeatureFlags>) => void = () => {};
  addWidget: (style: WidgetStyle, layout: WidgetLayout) => void = () => {};
  saveWidgetConfig: (formId: string, style: WidgetStyle, ids: string[] | null) => void = () => {};
  previewSnapshot: (ids: string[] | null) => WidgetSnapshot = () => emptySnapshot();
  setQuotaRefresh: (minutes: number) => void = () => {};
  refreshSnapshot: () => void = () => {};
  toggleReminder: (enabled: boolean) => void = () => {};
  recoverCalendar: () => void = () => {};
  testNotification: () => void = () => {};
  openNotifSettings: () => void = () => {};
  pairRelay: (origin: string, pairCode: string) => Promise<void> = async () => {};
  syncRelay: () => void = () => {};
  disconnectRelay: () => void = () => {};
  backup: () => void = () => {};
  restore: () => void = () => {};
  calendar: () => void = () => {};
  clearAll: () => void = () => {};
  openLegalDocument: (document: LegalDocumentId) => void = () => {};

  aboutToAppear(): void {
    this.relay = this.value.relayEndpoint;
    this.updateGridSpots();
  }

  private openPanel(p: SettingsPanel): void {
    hapticTap();
    this.relayPairCode = '';
    this.relayError = '';
    this.onPanelChange(p);
  }

  private currencyList(): string[] {
    return CURRENCIES.includes(this.value.book.displayCurrency)
      ? CURRENCIES : [this.value.book.displayCurrency].concat(CURRENCIES);
  }

  private zoneList(): string[] {
    const base = listTimeZones();
    return base.includes(this.value.book.displayZone) ? base : [this.value.book.displayZone].concat(base);
  }

  private liveSubCount(): number {
    return this.value.book.subscriptions.filter((s) => !s.deletedAtUtc).length;
  }

  private subName(id: string): string {
    return this.value.book.subscriptions.find((s) => s.id === id)?.name ?? '订阅';
  }

  aboutToDisappear(): void {
    this.relayPairCode = '';
  }

  private async submitRelay(): Promise<void> {
    if (this.relayPairing) return;
    this.relayPairing = true;
    this.relayError = '';
    let code = this.relayPairCode;
    this.relayPairCode = '';
    try {
      const attempt = this.pairRelay(this.relay, code);
      code = '';
      await attempt;
    } catch (error) {
      this.relayError = this.relayState ? 'Relay 同步状态保存失败，请重试' : (error as Error).message;
    } finally {
      code = '';
      this.relayPairing = false;
    }
  }

  private confirmRelayDisconnect(): void {
    this.getUIContext().showAlertDialog({
      title: '断开本机 Relay 连接？',
      message: '本机会移除连接凭据和缓存。再次连接需要新的配对码。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '断开', action: () => { this.relayError = ''; this.disconnectRelay(); } }
    });
  }

  private relaySourceSummary(): string {
    const sources = this.relayState?.weeklyCache?.sources ?? [];
    if (sources.length === 0) return '暂无来源覆盖数据';
    return sources.map((row) => `${row.device_label} · ${relayCoverageLabel(row.coverage_status)}`).join('\n');
  }

  private relayNotice(): string {
    const state = this.relayState;
    if (!state) return '';
    return relaySyncErrorMessage(state) || relaySourceNotice(state, this.value.book.displayZone);
  }

  @Builder
  panelHeader(title: string) {
    Column({ space: 4 }) {
      Row({ space: 4 }) {
        SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(15).fontColor([this.palette.textSecondary])
        Text('设置').fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary)
      }
      .padding({ right: 12, top: 4, bottom: 4 })
      .onClick(() => this.openPanel(''))

      Text(title)
        .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
        .fontColor(this.palette.textPrimary)
    }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 4, right: 4, top: 2 })
  }

  private featureFlags(): HarmonyFeatureFlags {
    return normalizeHarmonyFeatures(this.value.harmonyFeatures);
  }

  private toggleHarmonyFeature(key: 'immersiveMaterial' | 'pointLight' | 'immersiveScroll' | 'springOverscroll', enabled: boolean): void {
    hapticTap();
    if (key === 'immersiveMaterial') this.setHarmonyFeatures({ immersiveMaterial: enabled });
    else if (key === 'pointLight') this.setHarmonyFeatures({ pointLight: enabled });
    else if (key === 'immersiveScroll') this.setHarmonyFeatures({ immersiveScroll: enabled });
    else this.setHarmonyFeatures({ springOverscroll: enabled });
  }

  private harmonySummary(): string {
    const f = this.featureFlags();
    const parts: string[] = [];
    if (f.immersiveMaterial) parts.push('沉浸光感');
    if (f.pointLight) parts.push('点光源');
    if (f.immersiveScroll) parts.push('通顶滚动');
    if (f.springOverscroll) parts.push('弹性回弹');
    if (this.value.hapticsEnabled === true) parts.push('触感反馈');
    if (parts.length === 0) return '仅保留基础兼容模式 · 点此自定义';
    return `${parts.slice(0, 2).join(' · ')} · 已开 ${parts.length} 项`;
  }

  /* ---------- Sub-Panel 0: HarmonyOS 7.0 Native Features ---------- */

  @Builder
  harmonyPanel() {
    Column({ space: Spacing.sectionGap }) {
      this.panelHeader('鸿蒙特性')

      Column({ space: 8 }) {
        Row({ space: 10 }) {
          IconTile({
            symbol: $r('sys.symbol.sun_max'),
            tone: probeImmersiveMaterial().supported ? 'positive' : 'neutral',
            tileSize: 32,
            palette: this.palette
          })
          Column({ space: 2 }) {
            Text(probeImmersiveMaterial().supported ? 'HarmonyOS 7.0 沉浸光感已就绪' : '当前窗口使用标准磨砂降级')
              .fontSize(body.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
            Text(`硬件算力档位：${probeImmersiveMaterial().levelLabel} · 材质配置：${probeImmersiveMaterial().stateLabel}`)
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%')
      }
      .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette))

      Column({ space: 0 }) {
        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.sun_max'), tone: this.featureFlags().immersiveMaterial ? 'info' : 'neutral', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('沉浸光感材质').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text('底部悬浮胶囊与弹窗启用系统空间光感折射与按压光效反馈')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.featureFlags().immersiveMaterial })
            .selectedColor(this.palette.accentPrimary)
            .onChange((v: boolean) => {
              if (v !== this.featureFlags().immersiveMaterial) this.toggleHarmonyFeature('immersiveMaterial', v);
            })
        }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)

        line(this.palette, 60)

        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.eye'), tone: this.featureFlags().pointLight ? 'info' : 'neutral', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('边缘点光源微光').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text('悬浮栏与主操作按钮启用 HDS 柔和羽化点光源描边')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.featureFlags().pointLight })
            .selectedColor(this.palette.accentPrimary)
            .onChange((v: boolean) => {
              if (v !== this.featureFlags().pointLight) this.toggleHarmonyFeature('pointLight', v);
            })
        }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)

        line(this.palette, 60)

        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.square_stack_3d'), tone: this.featureFlags().immersiveScroll ? 'info' : 'neutral', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('沉浸通顶滚动').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text('页面上滑穿过状态栏直达屏幕顶边；关闭则固定避让状态栏')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.featureFlags().immersiveScroll })
            .selectedColor(this.palette.accentPrimary)
            .onChange((v: boolean) => {
              if (v !== this.featureFlags().immersiveScroll) this.toggleHarmonyFeature('immersiveScroll', v);
            })
        }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)

        line(this.palette, 60)

        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.arrow_clockwise'), tone: this.featureFlags().springOverscroll ? 'info' : 'neutral', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('弹性回弹动效').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text('列表滚到底顶与页面左右翻页保留鸿蒙阻尼弹簧回弹')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.featureFlags().springOverscroll })
            .selectedColor(this.palette.accentPrimary)
            .onChange((v: boolean) => {
              if (v !== this.featureFlags().springOverscroll) this.toggleHarmonyFeature('springOverscroll', v);
            })
        }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)

        line(this.palette, 60)

        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.waveform_path_ecg_square'), tone: this.value.hapticsEnabled === true ? 'info' : 'neutral', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('应用触感反馈').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text('操作确认与警示轻震动，底部切换保持静音')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.value.hapticsEnabled === true })
            .selectedColor(this.palette.accentPrimary)
            .onChange((v: boolean) => {
              if (v !== (this.value.hapticsEnabled === true)) this.setHaptics(v);
            })
        }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 }).alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .clip(true)
      .shadow(cardShadow(this.palette))

      Column({ space: 0 }) {
        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.calendar'), tone: 'neutral', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('系统日历与通知').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text(STORE_OFFLINE ? '订阅续费与取消截止提醒' : '独立订阅提醒账户与每周/月套餐额度通知')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
        }
        .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
        .onClick(() => this.openPanel('reminders'))
      }
      .width('100%')
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .clip(true)
      .shadow(cardShadow(this.palette))

      Text('仅接入实机已验证可用的 HarmonyOS 7.0 原生特性；每项均可随时独立开关或回退。')
        .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  /* ---------- Sub-Panel 2: Reminders & Calendar ---------- */
  @Builder
  remindersPanel() {
    Column({ space: Spacing.sectionGap }) {
      this.panelHeader('提醒与日历')

      Column({ space: 10 }) {
        Row({ space: 12 }) {
          IconTile({
            symbol: $r('sys.symbol.bell'),
            tone: this.reminderSync.permission === 'calendar' ? 'positive' : 'neutral',
            tileSize: 32,
            palette: this.palette
          })
          Column({ space: 2 }) {
            Text('系统日历提醒').fontSize(body.size).fontColor(this.palette.textPrimary)
            Text(permissionDetail(this.value.nativeReminders, this.reminderSync.permission))
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.value.nativeReminders })
            .selectedColor(this.palette.accentPrimary)
            .enabled(!this.reminderBusy)
            .onChange((v: boolean) => {
              if (v !== this.value.nativeReminders) this.toggleReminder(v);
            })
        }.width('100%')

        Text(`日历定时日程 ${this.reminderSync.calendarScheduled} 条 · 全天无定时 ${this.reminderSync.calendarAllDay} 条 · 应用内计划 ${this.upcomingReminders.length} 条`)
          .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        if (this.reminderSync.agentScheduled > 0) {
          Text(`旧代理提醒仍有 ${this.reminderSync.agentScheduled} 条`)
            .fontSize(micro.size).fontColor(this.palette.statusWarning)
        }
        if (this.reminderSync.failedCount > 0) {
          Text(`有 ${this.reminderSync.failedCount} 项系统同步操作失败，将自动重试`)
            .fontSize(micro.size).fontColor(this.palette.statusWarning)
        }
        if (this.reminderSync.permission === 'denied' && (this.value.nativeReminders || this.reminderSync.cleanupPending)) {
          Button('授权日历权限', { type: ButtonType.Normal })
            .width('100%').height(38).fontSize(caption.size).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
            .borderRadius(Radius.md).enabled(!this.reminderBusy)
            .onClick(() => this.recoverCalendar())
        }

        if (this.upcomingReminders.length > 0) {
          Column({ space: 0 }) {
            ForEach(this.upcomingReminders.slice(0, 5), (row: ReminderSchedule, idx: number) => {
              if (idx > 0) line(this.palette)
              Row({ space: 8 }) {
                Column({ space: 1 }) {
                  Text(`${this.subName(row.subscriptionId)} · ${row.targetKind === 'cancel_by' ? '取消截止' : '续费'}`)
                    .fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(row.presentation === 'same_day_all_day' ? '今日日程（无定时提醒）' :
                    fmtInstantShort(row.fireAtUtc, this.value.book.displayZone))
                    .fontSize(micro.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                StatusBadge({
                  label: backendLabel(row),
                  tone: row.status === 'scheduled' ? 'positive' : (row.status === 'failed' ? 'danger' : 'warning'),
                  palette: this.palette
                })
              }.width('100%').padding({ top: 7, bottom: 7 }).alignItems(VerticalAlign.Center)
            }, (row: ReminderSchedule, idx: number) => `${idx}:${row.id}:${row.status}:${row.backend}:${row.fireAtUtc}:${row.presentation}`)
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 2, bottom: 2 })
          .backgroundColor(this.palette.bgSubtle)
          .borderRadius(Radius.md)
        }

        if (this.reminderSync.cleanupPending) {
          Text(this.reminderSync.permission === 'denied' ? '旧日程待清理，恢复日历权限后会自动清理。' :
            '旧系统提醒待清理，稍后会自动重试。').fontSize(micro.size).fontColor(this.palette.statusWarning)
        }

        if (!STORE_OFFLINE) {
          Row({ space: 8 }) {
            Button('发测试通知', { type: ButtonType.Normal })
              .layoutWeight(1).height(38).fontSize(caption.size).fontColor(this.palette.textPrimary)
              .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
              .onClick(() => this.testNotification())
          }.width('100%')
        }

        Row({ space: 8 }) {
          Button('系统通知设置', { type: ButtonType.Normal })
            .layoutWeight(1).height(36).fontSize(caption.size).fontColor(this.palette.textSecondary)
            .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
            .onClick(() => this.openNotifSettings())
          Button('导出日历 .ics', { type: ButtonType.Normal })
            .layoutWeight(1).height(36).fontSize(caption.size).fontColor(this.palette.textSecondary)
            .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
            .onClick(() => this.calendar())
        }.width('100%')
      }
      .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette))

      Text(`开启后，续费与取消截止日程会写入「${EDITION_NAME} 订阅提醒」。` +
        (STORE_OFFLINE ? '定时通知由系统日历发送。' : '定时通知由系统日历发送，套餐周/月额度偏低时也会通过系统通知提醒一次。'))
        .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  private layoutSummaryText(): string {
    if (STORE_OFFLINE) return this.layouts.subs === 'cards' ? '卡片' : '长条';
    const summary = layoutsSummary(this.layouts);
    return summary === 'mixed' ? '自定义' : summary === 'cards' ? '全部卡片' : '全部长条';
  }

  private layoutDetailText(): string {
    if (STORE_OFFLINE) return '订阅列表';
    if (layoutsSummary(this.layouts) !== 'mixed') return '概览、订阅、用量和桌面小组件';
    const cards = LAYOUT_OPTIONS.filter((option) => layoutFor(this.layouts, option.surface) === 'cards').map((option) => option.label).join('、');
    return `卡片：${cards} · 其余为长条`;
  }

  @Builder
  layoutsPanel() {
    Column({ space: Spacing.sectionGap }) {
      this.panelHeader('显示样式')
      if (!STORE_OFFLINE) {
        Row({ space: 8 }) {
          ForEach(LAYOUT_PRESETS, (style: QuotaLayout) => {
            Button(style === 'cards' ? '全部卡片' : '全部长条', { type: ButtonType.Normal })
              .layoutWeight(1).height(40).borderRadius(Radius.md).fontSize(body.size)
              .backgroundColor(layoutsSummary(this.layouts) === style ? this.palette.accentPrimary : this.palette.bgSubtle)
              .fontColor(layoutsSummary(this.layouts) === style ? this.palette.accentOnPrimary : this.palette.textPrimary)
              .accessibilitySelected(layoutsSummary(this.layouts) === style)
              .onClick(() => { hapticTap(); this.setLayout(style); })
          }, (style: QuotaLayout) => style)
        }.width('100%')
      }

      Column() {
        ForEach(VISIBLE_LAYOUT_OPTIONS, (option: LayoutOption, index: number) => {
          if (index > 0) line(this.palette, Spacing.cardPad)
          Row({ space: 8 }) {
            Column({ space: 3 }) {
              Text(option.label).fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(option.detail).fontSize(caption.size).fontColor(this.palette.textMuted)
              if (this.value.usageTabEnabled !== true && (option.surface === 'today' || option.surface === 'usage')) {
                Text('「用量与额度」当前已关闭').fontSize(caption.size).fontColor(this.palette.textMuted)
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Column() {
              SegmentedBar({
                selected: layoutFor(this.layouts, option.surface),
                options: DISPLAY_STYLE_OPTIONS,
                compact: true,
                palette: this.palette,
                onSelect: (style: string) => this.setLayout(style === 'cards' ? 'cards' : 'bars', option.surface)
              })
            }.width(124)
          }.width('100%').padding(Spacing.cardPad).id('layout-row-' + option.surface)
        }, (option: LayoutOption) => option.surface)
      }
      .width('100%').backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  /* ---------- Sub-Panel 3: Desktop Widgets ---------- */

  private liveSubs(): Subscription[] {
    return this.value.book.subscriptions.filter((s) => !s.deletedAtUtc);
  }

  /** Deleted subscriptions drop out of the pick; the order follows the subscription list. */
  private pickedIds(): string[] {
    return this.liveSubs().filter((s) => this.editorPicked.includes(s.id)).map((s) => s.id);
  }

  private editorValid(): boolean {
    return this.editorNew || this.editorAll || this.pickedIds().length > 0;
  }

  private refreshEditorPreview(): void {
    this.editorPreview = this.previewSnapshot(this.editorNew || this.editorAll ? null : this.pickedIds());
  }

  private openWidgetEditor(w: PlacedWidgetView): void {
    hapticTap();
    this.editorNew = false;
    this.editorFormId = w.formId;
    this.editorLayout = w.layout;
    this.editorStyle = w.style;
    this.editorAll = w.ids === null;
    this.editorPicked = w.ids ? w.ids.slice() : [];
    this.refreshEditorPreview();
    this.editorOpen = true;
  }

  private openWidgetAdder(): void {
    hapticTap();
    this.editorNew = true;
    this.editorFormId = '';
    this.editorLayout = 'small';
    this.editorStyle = 'countdown';
    this.editorAll = true;
    this.editorPicked = [];
    this.refreshEditorPreview();
    this.editorOpen = true;
  }

  private togglePicked(id: string): void {
    this.editorPicked = this.editorPicked.includes(id)
      ? this.editorPicked.filter((x) => x !== id) : this.editorPicked.concat([id]);
    this.refreshEditorPreview();
  }

  private submitWidgetEditor(): void {
    if (!this.editorValid()) return;
    if (this.editorNew) {
      this.addWidget(this.editorStyle, this.editorLayout);
    } else {
      this.saveWidgetConfig(this.editorFormId, this.editorStyle, this.editorAll ? null : this.pickedIds());
    }
    this.editorOpen = false;
  }

  private styleMeta(style: WidgetStyle): WidgetStyleMeta {
    return WIDGET_STYLE_LIST.find((w) => w.key === style) ?? WIDGET_STYLE_LIST[0];
  }

  private widgetTitle(w: PlacedWidgetView): string {
    return `${this.styleMeta(w.style).name} ${sizeLabel(w.layout)}`;
  }

  private gridScale(): number {
    return widgetPreviewScale(this.gridWidth, medium2x4.width);
  }

  private editorScale(): number {
    return widgetPreviewScale(this.editorPreviewWidth, widgetPreviewSize(this.editorLayout).width);
  }

  private updateGridSpots(): void {
    const spots = placeHomeGrid(this.placed.map((w) => w.layout));
    let rows = 0;
    for (const spot of spots) rows = Math.max(rows, spot.row + spot.rowSpan);
    this.gridRows = rows;
    this.gridSpots = spots;
  }

  @Builder
  sizeGlyph(layout: WidgetLayout) {
    Row() {
      Row()
        .width(layout === 'medium' ? 28 : 14)
        .height(layout === 'compact' ? 7 : 14)
        .borderRadius(3)
        .border({ width: 1.5, color: this.palette.textMuted })
    }.width(32).justifyContent(FlexAlign.Center)
  }

  @Builder
  widgetHomeGrid() {
    Stack({ alignContent: Alignment.TopStart }) {
      ForEach(this.placed, (w: PlacedWidgetView, idx: number) => {
        Column() {
          ScaledWidgetPreview({
            snapshot: w.snapshot, layout: w.layout, variant: w.style, quotaLayout: this.layouts.widgets,
            palette: this.palette, previewScale: this.gridScale(), simulateStale: this.staleDemo,
            seasonOverride: this.seasonPreview
          })
        }
        .width(widgetPreviewSize(w.layout).width * this.gridScale())
        .height(widgetPreviewSize(w.layout).height * this.gridScale())
        .position({
          x: (this.gridSpots[idx]?.col ?? 0) * (small2x2.width + WIDGET_GRID_GAP) * this.gridScale(),
          y: widgetGridY(this.gridSpots[idx]?.row ?? 0, w.layout, this.gridScale())
        })
        .stateStyles({ normal: { .scale({ x: 1, y: 1 }) }, pressed: { .scale({ x: 0.98, y: 0.98 }) } })
        .animation({ duration: 120, curve: Curve.EaseOut })
        .onClick(() => this.openWidgetEditor(w))
      }, (w: PlacedWidgetView, idx: number) =>
        `${idx}:${w.formId}:${w.layout}:${w.style}:${w.snapshot.snapshotRev}:${w.snapshot.asOfUtc}:${(w.ids ?? []).join(',')}`)
    }
    .width(medium2x4.width * this.gridScale())
    .height(widgetGridHeight(this.gridRows, this.gridScale()))
  }

  @Builder
  widgetsPanel() {
    Column({ space: Spacing.sectionGap }) {
      Row() {
        Column({ space: 4 }) {
          Row({ space: 4 }) {
            SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(15).fontColor([this.palette.textSecondary])
            Text('设置').fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary)
          }
          .padding({ right: 12, top: 4, bottom: 4 })
          .onClick(() => this.openPanel(''))
          Text('桌面小组件')
            .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
            .fontColor(this.palette.textPrimary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Row({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(13).fontColor([this.palette.textSecondary])
          Text(this.relayRefreshing ? '刷新中' : '刷新').fontSize(caption.size).fontColor(this.palette.textSecondary)
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.full)
        .enabled(!this.relayRefreshing)
        .onClick(() => this.refreshSnapshot())
      }.width('100%').alignItems(VerticalAlign.Bottom).padding({ left: 4, right: 4, top: 2 })

      // The real home screen, as cards laid out on a two-column grid.
      Column({ space: 8 }) {
        Column() {
          if (this.placed.length > 0) {
            this.widgetHomeGrid()
          } else {
            Column({ space: 10 }) {
              Text('桌面上还没有小组件').fontSize(caption.size).fontColor(this.palette.textMuted)
              Button('＋ 添加小组件', { type: ButtonType.Normal })
                .height(30).fontSize(micro.size).fontWeight(FontWeight.Medium)
                .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
                .borderRadius(Radius.full).padding({ left: 12, right: 12 })
                .onClick(() => this.openWidgetAdder())
            }.height(small2x2.height * this.gridScale()).justifyContent(FlexAlign.Center)
          }
        }
        .width('100%')
        .padding({ top: 20, bottom: 20, left: 10, right: 10 })
        .backgroundColor(this.palette.bgSubtle)
        .borderRadius(Radius.lg)
        .alignItems(HorizontalAlign.Center)
        .onAreaChange((_old: Area, area: Area) => {
          const w = Number(area.width) - 20;
          if (w > 0 && Math.abs(w - this.gridWidth) > 0.5) this.gridWidth = w;
        })

        Text(`快照 #${this.snapshot.snapshotRev} · 截至 ${fmtInstantShort(this.snapshot.asOfUtc, this.value.book.displayZone)} · ${this.staleDemo || this.snapshot.stale ? '已标记过期' : '数据新鲜'}`)
          .fontSize(micro.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).padding({ left: 4, right: 4 })
      }.width('100%').alignItems(HorizontalAlign.Start)

      if (this.placed.length > 0) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text('我的小组件').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
            Text(`${this.placed.length} 张`).fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
              .layoutWeight(1)
            Row({ space: 4 }) {
              SymbolGlyph($r('sys.symbol.plus')).fontSize(13).fontColor([this.palette.textSecondary])
              Text('添加').fontSize(caption.size).fontColor(this.palette.textSecondary)
            }
            .padding({ left: 8, right: 4, top: 4, bottom: 4 })
            .onClick(() => this.openWidgetAdder())
          }.width('100%').padding({ left: 4, right: 4 }).alignItems(VerticalAlign.Center)

          Column({ space: 0 }) {
            ForEach(this.placed, (w: PlacedWidgetView, idx: number) => {
              if (idx > 0) line(this.palette, 60)
              Row({ space: 12 }) {
                this.sizeGlyph(w.layout)
                Column({ space: 2 }) {
                  Text(this.widgetTitle(w)).fontSize(body.size).fontColor(this.palette.textPrimary)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(w.scope).fontSize(caption.size)
                    .fontColor(w.scopeMissing ? this.palette.statusWarning : this.palette.textMuted)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
              }
              .width('100%').constraintSize({ minHeight: 52 })
              .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 10, bottom: 10 })
              .onClick(() => this.openWidgetEditor(w))
            }, (w: PlacedWidgetView, idx: number) => `${idx}:${w.formId}:${w.layout}:${w.style}:${w.scope}:${w.scopeMissing}`)
          }
          .width('100%')
          .backgroundColor(this.palette.bgSurface)
          .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
          .clip(true)
          .shadow(cardShadow(this.palette))

          Text('点小组件或这一行，修改它的样式和统计哪些订阅。卡片的位置、尺寸和移除在桌面上长按卡片调整。')
            .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textSecondary).padding({ left: 4, right: 4 })
        }.width('100%').alignItems(HorizontalAlign.Start)
      }

      if (!STORE_OFFLINE) {
        Column({ space: 8 }) {
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text('模拟数据过期').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text('把快照时间拨回 24 小时，验证小组件不会把昨天的数字当成今天。')
                .fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Toggle({ type: ToggleType.Switch, isOn: this.staleDemo })
              .id('widget-stale-preview-switch')
              .selectedColor(this.palette.accentPrimary)
              .onChange((v: boolean) => { this.staleDemo = v; })
          }.width('100%')
          Text(`过期规则：展示时区跨日，或快照超过 6 小时。当前真实快照${this.snapshot.stale ? '已过期' : '未过期'}。`)
            .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted)
        }
        .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .shadow(cardShadow(this.palette))
      }

    }
    .width('100%').alignItems(HorizontalAlign.Start)
    .bindSheet($$this.editorOpen, this.widgetEditorSheet(), {
      height: SheetSize.LARGE,
      showClose: false,
      dragBar: true,
      backgroundColor: this.palette.bgElevated
    })
  }

  @Builder
  widgetEditorSheet() {
    Column({ space: 12 }) {
      Text(this.editorNew ? '添加小组件' : '编辑小组件')
        .fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary)
        .width('100%').textAlign(TextAlign.Center).padding({ top: 4 })

      Scroll() {
        Column({ space: 16 }) {
          Column() {
            ScaledWidgetPreview({
              snapshot: this.editorPreview, layout: this.editorLayout, variant: this.editorStyle,
              quotaLayout: this.layouts.widgets, palette: this.palette, previewScale: this.editorScale(),
              seasonOverride: this.seasonPreview
            })
          }
          .width('100%').height(200).padding({ left: 16, right: 16 })
          .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
          .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.lg)
          .id('widget-preview-' + this.editorStyle + '-' + this.layouts.widgets)
          .onAreaChange((_old: Area, area: Area) => {
            const width = Number(area.width) - 32;
            if (width > 0 && Math.abs(width - this.editorPreviewWidth) >= 1) this.editorPreviewWidth = width;
          })

          Column({ space: 8 }) {
            SegmentedBar({
              selected: this.editorStyle,
              options: WIDGET_STYLE_OPTIONS,
              compact: true,
              palette: this.palette,
              onSelect: (v: string) => { this.editorStyle = v as WidgetStyle; }
            })
            Text(this.styleMeta(this.editorStyle).description)
              .fontSize(caption.size).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
            if (!STORE_OFFLINE && this.editorStyle === 'countdown') {
              Text('倒计时以数字为主。长条 / 卡片的差异主要体现在进度、额度和预算类小组件。')
                .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted)
                .padding({ left: 4, right: 4 })
            }
          }.width('100%').alignItems(HorizontalAlign.Start)

          if (this.editorNew) {
            SegmentedBar({
              selected: this.editorLayout,
              options: WIDGET_SIZE_OPTIONS,
              palette: this.palette,
              onSelect: (v: string) => { this.editorLayout = v as WidgetLayout; }
            })
            Text('添加到桌面后，可以回到这里选它统计哪些订阅。')
              .fontSize(caption.size).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
          } else {
            Text(`尺寸 ${sizeLabel(this.editorLayout)} · 位置、尺寸和移除在桌面上长按卡片调整`)
              .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1').padding({ left: 4, right: 4 })

            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text('全部订阅').fontSize(body.size).fontColor(this.palette.textPrimary)
                Text(this.editorAll ? '以后新加的订阅也会算进来。' : (STORE_OFFLINE ?
                  '合计和下一笔扣款仅统计下方选中的订阅。' : '只算下面选中的订阅：合计、下一笔扣款和额度都只看它们。'))
                  .fontSize(caption.size).fontColor(this.palette.textMuted)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Toggle({ type: ToggleType.Switch, isOn: this.editorAll })
                .selectedColor(this.palette.accentPrimary)
                .onChange((v: boolean) => {
                  if (v === this.editorAll) return;
                  this.editorAll = v;
                  this.refreshEditorPreview();
                })
            }
            .width('100%').padding(Spacing.cardPad)
            .backgroundColor(this.palette.bgSurface)
            .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })

            if (!this.editorValid()) {
              Text('至少选一个订阅。').fontSize(caption.size).fontColor(this.palette.statusWarning).padding({ left: 4, right: 4 })
            }

            if (!this.editorAll && this.liveSubs().length === 0) {
              Text('还没有订阅，先在「订阅」里添加。')
                .fontSize(caption.size).fontColor(this.palette.textSecondary)
                .width('100%').padding(Spacing.cardPad)
                .backgroundColor(this.palette.bgSurface)
                .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
            }

            if (!this.editorAll && this.liveSubs().length > 0) {
              Column({ space: 0 }) {
                ForEach(this.liveSubs(), (s: Subscription, idx: number) => {
                  if (idx > 0) line(this.palette, 44)
                  Row({ space: 12 }) {
                    Checkbox({ name: s.id })
                      .select(this.editorPicked.includes(s.id))
                      .selectedColor(this.palette.accentPrimary)
                      .width(18).height(18)
                      .hitTestBehavior(HitTestMode.None)
                      .accessibilityText(s.name)
                    Text(s.name).fontSize(body.size).fontColor(this.palette.textPrimary).layoutWeight(1)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    if (this.editorStyle === 'quota' && !this.quotaSubIds.includes(s.id)) {
                      Text('无额度数据').fontSize(micro.size).fontColor(this.palette.textSecondary)
                    }
                    if (s.status !== 'active') {
                      Text(s.status === 'paused' ? '已暂停' : '已取消').fontSize(micro.size).fontColor(this.palette.textSecondary)
                    }
                  }
                  .width('100%').constraintSize({ minHeight: 44 })
                  .padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 8, bottom: 8 })
                  .onClick(() => this.togglePicked(s.id))
                }, (s: Subscription, idx: number) => `${idx}:${s.id}:${s.name}:${s.status}:${this.editorPicked.includes(s.id)}`)
              }
              .width('100%')
              .backgroundColor(this.palette.bgSurface)
              .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
              .clip(true)
            }

            if (!this.editorAll && this.editorStyle === 'quota' && this.relayState) {
              Text('Relay 的额度池不区分订阅，只统计部分订阅时这张卡片不显示额度。')
                .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
            }
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ bottom: 8 })
      }
      .layoutWeight(1).scrollBar(BarState.Off).align(Alignment.Top)

      Button(this.editorNew ? '添加到桌面' : '保存', { type: ButtonType.Normal })
        .width('100%').height(44).fontSize(body.size).fontWeight(FontWeight.Medium)
        .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
        .borderRadius(Radius.md).enabled(this.editorValid()).opacity(this.editorValid() ? 1 : 0.4)
        .onClick(() => this.submitWidgetEditor())
    }
    .width('100%').height('100%')
    .padding({ left: Spacing.pageX, right: Spacing.pageX, top: 8, bottom: 24 })
  }

  private seasonSelectOptions(): SelectOption[] {
    const out: SelectOption[] = [{ value: `跟随日期（${seasonLabel(this.dateSeason)}）` }];
    for (const s of SEASONS) {
      out.push({ value: seasonLabel(s) });
    }
    return out;
  }

  private seasonSelectIndex(): number {
    if (!this.seasonPreview) return 0;
    const idx = SEASONS.indexOf(this.seasonPreview as Season);
    return idx >= 0 ? idx + 1 : 0;
  }

  private seasonSelectValue(): string {
    if (this.seasonPreview) return seasonLabel(this.seasonPreview as Season);
    return `跟随日期 · ${seasonLabel(this.dateSeason)}`;
  }

  private hasUnseenAnnouncement(): boolean {
    return pendingAnnouncement(this.value.seenAnnouncements ?? []) !== null;
  }

  /* ---------- Sub-Panel 3.5: Announcements & Popup Previews ---------- */

  @Builder
  announcementsPanel() {
    Column({ space: Spacing.sectionGap }) {
      this.panelHeader('公告')

      Column({ space: 8 }) {
        Row() {
          Text('历史公告').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).layoutWeight(1)
          Text(`${ANNOUNCEMENTS.length} 条`).fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
        }.width('100%').padding({ left: 4, right: 4 })

        Column({ space: 0 }) {
          if (ANNOUNCEMENTS.length === 0) {
            Text('暂无公告。').fontSize(caption.size).fontColor(this.palette.textMuted).padding(Spacing.cardPad).width('100%')
          } else {
            ForEach(sortedAnnouncements(), (a: Announcement, idx: number) => {
              if (idx > 0) line(this.palette, 60)
              Row({ space: 12 }) {
                IconTile({ symbol: $r('sys.symbol.bell'), tone: a.kind === 'important' ? 'warning' : 'neutral', tileSize: 32, palette: this.palette })
                Column({ space: 2 }) {
                  Text(a.title).fontSize(body.size).fontColor(this.palette.textPrimary)
                  Text(`${a.kind === 'important' ? '重要' : '新功能'} · ${fmtDateShort(a.date, this.today)}`)
                    .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
              }
              .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
              .onClick(() => {
                hapticTap();
                this.onPreviewAnnouncement(a);
              })
            }, (a: Announcement) => a.id)
          }
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      Column({ space: 8 }) {
        Text('弹窗模板预览').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).padding({ left: 4 })
        Column({ space: 0 }) {
          ForEach(REMINDER_PREVIEW_SAMPLES, (sample: ReminderPreviewSample, idx: number) => {
            if (idx > 0) line(this.palette, 60)
            Row({ space: 12 }) {
              IconTile({ symbol: sample.icon, tone: 'neutral', tileSize: 32, palette: this.palette })
              Text(sample.label).fontSize(body.size).fontColor(this.palette.textPrimary).layoutWeight(1)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
            }
            .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            .onClick(() => {
              hapticTap();
              this.onPreviewReminder(sample.card);
            })
          }, (sample: ReminderPreviewSample) => sample.label)

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.eye'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Text('公告 · 新功能').fontSize(body.size).fontColor(this.palette.textPrimary).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => {
            hapticTap();
            this.onPreviewAnnouncement(ANNOUNCEMENTS[0] ?? TEMPLATE_IMPORTANT);
          })

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.eye'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Text('公告 · 重要通知').fontSize(body.size).fontColor(this.palette.textPrimary).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => {
            hapticTap();
            this.onPreviewAnnouncement(TEMPLATE_IMPORTANT);
          })
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))

        Text('预览只用示例内容，按钮不会改动任何数据。提醒弹窗在到点时自动出现；公告每条只弹一次，且只在当次打开没有提醒时出现。')
          .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  /* ---------- Sub-Panel 4: Relay Sync ---------- */

  @Builder
  relayPanel() {
    Column({ space: Spacing.sectionGap }) {
      this.panelHeader('用量同步（Relay）')

      Column({ space: 10 }) {
        if (this.relayState) {
          StatusBadge({ label: relayStatusLabel(this.relayState),
            tone: this.relayState.lastError ? 'warning' : 'info', palette: this.palette })
          Text(this.relayState.origin).fontSize(body.size).fontColor(this.palette.textPrimary)
          Text(this.relayState.lastSyncAtMs === undefined ? '尚未同步' :
            `上次同步 ${fmtInstantShort(new Date(this.relayState.lastSyncAtMs).toISOString(), this.value.book.displayZone)}`)
            .fontSize(caption.size).fontColor(this.palette.textMuted)
          Text(this.relaySourceSummary()).fontSize(caption.size).fontColor(this.palette.textSecondary)
          if (this.relayNotice()) {
            NoticeBox({ message: this.relayNotice(), tone: this.relayState.lastError ? 'warning' : 'info', palette: this.palette })
          }
          if (this.relayState.state === 'auth_required') {
            Text('断开本机连接后，可输入新的只读配对码。')
              .fontSize(caption.size).fontColor(this.palette.statusWarning)
          }
          Button(this.relayRefreshing || this.relayPairing ? '正在同步…' : '立即同步', { type: ButtonType.Normal })
            .enabled(!this.relayRefreshing && !this.relayPairing && this.relayState.state !== 'auth_required')
            .width('100%').height(40).fontSize(caption.size)
            .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
            .borderRadius(Radius.md).onClick(() => this.syncRelay())
          Button('断开本机', { type: ButtonType.Normal })
            .width('100%').height(40).fontSize(caption.size)
            .fontColor(this.palette.statusDanger).backgroundColor(this.palette.bgSubtle)
            .borderRadius(Radius.md).onClick(() => this.confirmRelayDisconnect())
        } else {
          Text('使用只读配对码同步近 7 天用量与周额度。本机隧道可用 http://127.0.0.1:8787。')
            .fontSize(caption.size).fontColor(this.palette.textMuted)
          TextInput({ text: this.relay, placeholder: 'https://relay.example.com' })
            .type(InputType.URL).height(42).fontSize(body.size).fontColor(this.palette.textPrimary)
            .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
            .enabled(!this.relayPairing).onChange((v: string) => { this.relay = v; })
          TextInput({ text: this.relayPairCode, placeholder: '只读配对码' })
            .type(InputType.Password).enableAutoFill(false).showPasswordIcon(false).maxLength(43)
            .height(42).fontSize(body.size).fontColor(this.palette.textPrimary)
            .backgroundColor(this.palette.bgSubtle).borderRadius(Radius.md)
            .enabled(!this.relayPairing).onChange((v: string) => { if (!this.relayPairing) this.relayPairCode = v; })
          Button(this.relayPairing ? '正在配对…' : '配对连接', { type: ButtonType.Normal })
            .enabled(!this.relayPairing && this.relay.length > 0 && this.relayPairCode.length > 0)
            .width('100%').height(40).fontSize(caption.size).fontWeight(FontWeight.Medium)
            .fontColor(this.palette.accentOnPrimary).backgroundColor(this.palette.accentPrimary)
            .borderRadius(Radius.md).onClick(() => { this.submitRelay(); })
        }
        if (this.relayError.length > 0) {
          Text(this.relayError).fontSize(caption.size).fontColor(this.palette.statusDanger)
        }
        if (this.value.usageTabEnabled === true) {
          Button('查看配置说明', { type: ButtonType.Normal })
            .width('100%').height(36).fontSize(caption.size).borderRadius(Radius.md)
            .backgroundColor(this.palette.bgSubtle).fontColor(this.palette.textPrimary)
            .onClick(() => this.openUsageGuide())
        }
      }
      .width('100%').padding(Spacing.cardPad).alignItems(HorizontalAlign.Start)
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .shadow(cardShadow(this.palette))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  /* ---------- Sub-Panel 5: Reset & Clear ---------- */

  @Builder
  resetPanel() {
    Column({ space: Spacing.sectionGap }) {
      this.panelHeader('重置与清空')

      Column({ space: 0 }) {
        Row({ space: 12 }) {
          IconTile({ symbol: $r('sys.symbol.trash'), tone: 'danger', tileSize: 32, palette: this.palette })
          Column({ space: 2 }) {
            Text('清空本机账本记录').fontSize(body.size).fontColor(this.palette.statusDanger)
            Text('删除订阅、价格版本、汇率、实付及其附属记录和自定义图标')
              .fontSize(caption.size).fontColor(this.palette.textMuted)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
        }
        .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 14, bottom: 14 })
        .onClick(() => this.clearAll())
      }
      .width('100%')
      .backgroundColor(this.palette.bgSurface)
      .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
      .clip(true)
      .shadow(cardShadow(this.palette))

      Text((STORE_OFFLINE ? '保留外观与合规同意状态。' : '保留外观。') +
        '此操作无法撤销，建议先在「设置 → 数据」导出 JSON 备份。')
        .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  /* ---------- Main One-Screen Settings Index (1:1 Claude f3837a1) ---------- */

  @Builder
  legalLink(document: LegalDocumentId) {
    Button(`《${offlineLegalDocument(document).title}》`, { type: ButtonType.Normal })
      .width('100%').constraintSize({ minHeight: 44, maxWidth: 280 }).fontSize(body.size)
      .fontColor(this.palette.accentPrimary).backgroundColor(this.palette.bgSubtle)
      .borderRadius(Radius.md).onClick(() => this.openLegalDocument(document))
  }

  @Builder
  mainSettingsList() {
    Column({ space: Spacing.sectionGap }) {
      Stack({ alignContent: Alignment.TopStart }) {
        Row() {
          HeaderArt({ page: 'settings', season: this.season, palette: this.palette })
        }
        .width('100%')
        .height(0)
        .justifyContent(FlexAlign.End)
        .alignItems(VerticalAlign.Top)
        .offset({ x: 16, y: -14 })
        .hitTestBehavior(HitTestMode.None)

        Column({ space: 2 }) {
          Text('偏好与数据').fontSize(caption.size).lineHeight(16).fontColor(this.palette.textMuted)
          Text('设置')
            .fontSize(26).lineHeight(32).fontWeight(FontWeight.Bold).letterSpacing(-0.5)
            .fontColor(this.palette.textPrimary)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 4, right: 4, top: 10, bottom: 4 })
      }
      .width('100%')

      // 1. Everyday (常用)
      Column({ space: 8 }) {
        Text('常用').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).padding({ left: 4 })
        Column({ space: 0 }) {
          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.coins'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Text('主币种').fontSize(body.size).fontColor(this.palette.textPrimary).layoutWeight(1)
            Select(this.currencyList().map((c): SelectOption => ({ value: c })))
              .selected(Math.max(0, this.currencyList().indexOf(this.value.book.displayCurrency)))
              .value(this.value.book.displayCurrency)
              .font({ size: body.size }).fontColor(this.palette.textSecondary)
              .backgroundColor(Color.Transparent)
              .onSelect((i: number) => this.settingsChange(this.currencyList()[i], this.value.book.displayZone))
          }.width('100%').padding({ left: Spacing.cardPad, right: 8, top: 8, bottom: 8 }).alignItems(VerticalAlign.Center)

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.worldclock'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('展示时区').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(`${formatUtcOffset(this.value.book.displayZone)} · 今天 ${fmtDateShort(this.today, this.today)}`)
                .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Select(this.zoneList().map((z): SelectOption => ({ value: z })))
              .selected(Math.max(0, this.zoneList().indexOf(this.value.book.displayZone)))
              .value((this.value.book.displayZone.split('/').pop() ?? this.value.book.displayZone).replace(/_/g, ' '))
              .font({ size: caption.size }).fontColor(this.palette.textSecondary)
              .backgroundColor(Color.Transparent)
              .onSelect((i: number) => this.settingsChange(this.value.book.displayCurrency, this.zoneList()[i]))
          }.width('100%').padding({ left: Spacing.cardPad, right: 8, top: 8, bottom: 8 }).alignItems(VerticalAlign.Center)

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.sun_max'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Text('外观').fontSize(body.size).fontColor(this.palette.textPrimary).layoutWeight(1)
            Select(THEME_LABELS.map((l): SelectOption => ({ value: l })))
              .selected(Math.max(0, THEME_KEYS.indexOf(this.value.theme)))
              .value(themeLabel(this.value.theme))
              .font({ size: body.size }).fontColor(this.palette.textSecondary)
              .backgroundColor(Color.Transparent)
              .onSelect((i: number) => {
                hapticTap();
                this.setTheme(THEME_KEYS[i]);
              })
          }.width('100%').padding({ left: Spacing.cardPad, right: 8, top: 8, bottom: 8 }).alignItems(VerticalAlign.Center)

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.rectangle_stack'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 3 }) {
              Text('显示样式').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(this.layoutDetailText()).fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Text(this.layoutSummaryText()).fontSize(caption.size).fontColor(this.palette.textSecondary)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.openPanel('layouts'))

          line(this.palette, 60)

          if (!STORE_OFFLINE) {
            Row({ space: 12 }) {
              IconTile({ symbol: $r('sys.symbol.waveform_path_ecg_square'), tone: 'neutral', tileSize: 32, palette: this.palette })
              Column({ space: 2 }) {
                Text('用量与额度').fontSize(body.size).fontColor(this.palette.textPrimary)
                Text('开启底部「用量」页与概览额度卡片').fontSize(caption.size).fontColor(this.palette.textMuted)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              // A first-time request can be canceled, so keep the switch on the saved value.
              ForEach([this.usageToggleRevision], (_revision: number) => {
                Toggle({ type: ToggleType.Switch, isOn: this.value.usageTabEnabled === true })
                  .selectedColor(this.palette.accentPrimary)
                  .id(this.value.usageTabEnabled === true ? 'usage-tab-switch-on' : 'usage-tab-switch-off')
                  .accessibilityText('用量与额度')
                  .onChange((enabled: boolean) => {
                    if (enabled === (this.value.usageTabEnabled === true)) return;
                    this.usageToggleRevision += 1;
                    this.setUsageEnabled(enabled);
                  })
              }, (revision: number) => String(revision))
            }.width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })

            line(this.palette, 60)

            Row({ space: 12 }) {
              IconTile({ symbol: $r('sys.symbol.arrow_clockwise'), tone: 'neutral', tileSize: 32, palette: this.palette })
              Column({ space: 2 }) {
                Text('额度自动刷新').fontSize(body.size).fontColor(this.palette.textPrimary)
                Text('定时刷新只在应用开着时；切回应用时距上次超过 1 分钟也会刷新')
                  .fontSize(caption.size).fontColor(this.palette.textMuted)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Select(QUOTA_REFRESH_MINUTES.map((m): SelectOption => ({ value: refreshLabel(m) })))
                .selected(Math.max(0, QUOTA_REFRESH_MINUTES.indexOf(normalizeQuotaRefreshMin(this.value.quotaAutoRefreshMin))))
                .value(refreshLabel(normalizeQuotaRefreshMin(this.value.quotaAutoRefreshMin)))
                .font({ size: caption.size }).fontColor(this.palette.textSecondary)
                .backgroundColor(Color.Transparent)
                .onSelect((i: number) => {
                  hapticTap();
                  if (i >= 0 && i < QUOTA_REFRESH_MINUTES.length) this.setQuotaRefresh(QUOTA_REFRESH_MINUTES[i]);
                })
            }.width('100%').padding({ left: Spacing.cardPad, right: 8, top: 8, bottom: 8 }).alignItems(VerticalAlign.Center)

            line(this.palette, 60)
          }

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.paintbrush'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('头图季节').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(this.seasonPreview ? '仅预览，重新打开后恢复跟随日期' : '按节气，随展示时区所在半球')
                .fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Select(this.seasonSelectOptions())
              .selected(this.seasonSelectIndex())
              .value(this.seasonSelectValue())
              .font({ size: caption.size }).fontColor(this.palette.textSecondary)
              .backgroundColor(Color.Transparent)
              .onSelect((i: number) => {
                hapticTap();
                if (i === 0) this.onSeasonPreviewChange(null);
                else if (i >= 1 && i <= SEASONS.length) this.onSeasonPreviewChange(SEASONS[i - 1]);
              })
          }.width('100%').padding({ left: Spacing.cardPad, right: 8, top: 8, bottom: 8 }).alignItems(VerticalAlign.Center)

        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))

        Text('展示时区只决定看板上的「今天」，不会改动任何订阅的账单日或账单时区。')
          .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).padding({ left: 4, right: 4 })
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 2. Features (功能 — each opens a focused sub-panel)
      Column({ space: 8 }) {
        Text('功能').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).padding({ left: 4 })
        Column({ space: 0 }) {
          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.sun_max'), tone: this.featureFlags().immersiveMaterial ? 'info' : 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('鸿蒙特性').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(this.harmonySummary())
                .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.openPanel('harmony'))

          if (STORE_OFFLINE) {
            line(this.palette, 60)
            Row({ space: 12 }) {
              IconTile({ symbol: $r('sys.symbol.coins'), tone: 'neutral', tileSize: 32, palette: this.palette })
              Column({ space: 2 }) {
                Text('汇率').fontSize(body.size).fontColor(this.palette.textPrimary)
                Text('内置参考汇率与手动汇率').fontSize(caption.size).fontColor(this.palette.textMuted)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
            }
            .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            .onClick(() => this.openPanel('fx'))
          }

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.bell'), tone: this.reminderSync.permission === 'calendar' ? 'positive' : 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('提醒与日历').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(`${this.upcomingReminders.length} 条排程 · 可写入系统日历`).fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Text(permissionSummary(this.value.nativeReminders, this.reminderSync.permission))
              .fontSize(caption.size).fontColor(this.palette.textSecondary)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.openPanel('reminders'))

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.square_grid_2x2'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('桌面小组件').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(`2×1 / 2×2 / 2×4 · 快照 #${this.snapshot.snapshotRev}`)
                .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Text(`${this.widgetCount} 个`).fontSize(caption.size).fontColor(this.palette.textSecondary).fontFeature('tnum 1')
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.openPanel('widgets'))

          if (!STORE_OFFLINE) {
            line(this.palette, 60)

            Row({ space: 12 }) {
              IconTile({ symbol: $r('sys.symbol.bell'), tone: 'neutral', tileSize: 32, palette: this.palette })
              Column({ space: 2 }) {
                Text('公告').fontSize(body.size).fontColor(this.palette.textPrimary)
                Text(`${ANNOUNCEMENTS.length} 条 · 最新 ${fmtDateShort(sortedAnnouncements()[0]?.date ?? this.today, this.today)} · 弹窗模板预览`)
                  .fontSize(caption.size).fontColor(this.palette.textMuted).fontFeature('tnum 1')
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              if (this.hasUnseenAnnouncement()) {
                StatusBadge({ label: '新', tone: 'info', palette: this.palette })
              }
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
            }
            .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            .onClick(() => this.openPanel('announcements'))

            line(this.palette, 60)

            Row({ space: 12 }) {
              IconTile({ symbol: $r('sys.symbol.externaldrive'), tone: 'neutral', tileSize: 32, palette: this.palette })
              Column({ space: 2 }) {
                Text('用量同步（Relay）').fontSize(body.size).fontColor(this.palette.textPrimary)
                Text(this.relayState ? relayStatusLabel(this.relayState) : '配对后同步近 7 天用量与周额度')
                  .fontSize(caption.size).fontColor(this.palette.textMuted)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
            }
            .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
            .onClick(() => this.openPanel('relay'))
          }


        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 3. Data (数据)
      Column({ space: 8 }) {
        Row() {
          Text('数据').fontSize(cardTitle.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textPrimary).layoutWeight(1)
          Text('本地 SQLite').fontSize(caption.size).fontColor(this.palette.textMuted)
        }.width('100%').padding({ left: 4, right: 4 })

        Column({ space: 0 }) {
          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.download'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('导出 JSON 备份').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text(`${this.liveSubCount()} 个订阅 · 不含任何密钥`)
                .fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.backup())

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.upload'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('从备份恢复').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text('校验通过后替换本机账本数据').fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.restore())

          line(this.palette, 60)

          Row({ space: 12 }) {
            IconTile({ symbol: $r('sys.symbol.trash'), tone: 'neutral', tileSize: 32, palette: this.palette })
            Column({ space: 2 }) {
              Text('重置与清空').fontSize(body.size).fontColor(this.palette.textPrimary)
              Text('清空本机账本记录').fontSize(caption.size).fontColor(this.palette.textMuted)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.palette.textMuted])
          }
          .width('100%').padding({ left: Spacing.cardPad, right: Spacing.cardPad, top: 12, bottom: 12 })
          .onClick(() => this.openPanel('reset'))
        }
        .width('100%')
        .backgroundColor(this.palette.bgSurface)
        .border({ width: 1, color: this.palette.borderDefault, radius: Radius.lg })
        .clip(true)
        .shadow(cardShadow(this.palette))
      }.width('100%').alignItems(HorizontalAlign.Start)

      // 4. About Footer with faint seasonal line sketch backdrop (48a61f0)
      Stack({ alignContent: Alignment.Bottom }) {
        SeasonSketch({ season: this.season, palette: this.palette })
        Column({ space: 6 }) {
          Image($r('app.media.app_icon')).width(40).height(40).borderRadius(11)
          if (STORE_OFFLINE) {
            Text('关于与离线隐私').fontSize(micro.size).fontColor(this.palette.textMuted)
          }
          Text(STORE_OFFLINE ? `${EDITION_NAME}（单机离线版）v1.0.0` : `${EDITION_NAME} 1.0.0`)
            .fontSize(caption.size).fontWeight(FontWeight.Medium).fontColor(this.palette.textSecondary)
          Text(STORE_OFFLINE ? '账本在本机处理，应用不申请网络权限或连接服务器。' :
            '数据只保存在本机，离线可用。「预计扣款」由订阅推算。')
            .fontSize(micro.size).lineHeight(16).fontColor(this.palette.textMuted).textAlign(TextAlign.Center)
            .constraintSize({ maxWidth: 280 })
          if (STORE_OFFLINE) {
            this.legalLink('privacy')
            this.legalLink('agreement')
            this.legalLink('licenses')
          }
        }.width('100%').alignItems(HorizontalAlign.Center).padding({ top: 10, bottom: 16 })
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      if (this.panel === 'harmony') {
        this.harmonyPanel()
      } else if (this.panel === 'reminders') {
        this.remindersPanel()
      } else if (this.panel === 'widgets') {
        this.widgetsPanel()
      } else if (this.panel === 'layouts') {
        this.layoutsPanel()
      } else if (STORE_OFFLINE && this.panel === 'fx') {
        Column({ space: Spacing.sectionGap }) {
          this.panelHeader('汇率')
          OfflineFxSettings({
            palette: this.palette,
            rates: this.value.book.fxRates,
            today: this.today,
            displayCurrency: this.value.book.displayCurrency,
            changeRate: this.changeFxRate,
            resetRates: this.resetFxRates
          })
        }.width('100%').alignItems(HorizontalAlign.Start)
      } else if (!STORE_OFFLINE && this.panel === 'announcements') {
        this.announcementsPanel()
      } else if (!STORE_OFFLINE && this.panel === 'relay') {
        this.relayPanel()
      } else if (this.panel === 'reset') {
        this.resetPanel()
      } else {
        this.mainSettingsList()
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
