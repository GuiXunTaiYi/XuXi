import { subscriptionIconFile } from '../core/customIcon';
import { EDITION_NAME, STORE_OFFLINE } from '../core/edition';
import { LegalDocumentId, OFFLINE_POLICY_VERSION, hasAcceptedOfflinePrivacy } from '../core/legalConsent';
import { customIconExists, customIconUri } from '../platform/CustomIconFiles';
import { TOP_BLUR_BAND, topBlurStops } from '../core/immersiveChrome';
import { Layouts, sanitizeLayouts } from '../core/layouts';
import { common } from '@kit.AbilityKit';
import { LedgerController, LedgerAction, RELAY_SYNC_SKIP } from '../data/LedgerController';
import { Ledger, WidgetLayout, WidgetStyle, freshLedger, readLegalConsentSync, writeLegalConsentSync } from '../data/Store';
import { BackupImport, isRestrictedDirectOpenUrl, parseBackup, safeActionUrl, serializeBackup } from '../core/backup';
import { buildIcsCalendar } from '../core/calendar';
import {
  TabKey, UsageGuideSource, shouldShowUsageGuide, tabIndexOf, tabKeyAt, visiblePage
} from '../core/usageNavigation';
import { FxBackfillTarget, fxRateKey, hasExactFxRate, missingFxTargets } from '../core/fxBackfill';
import { diffDays, isValidLocalDate } from '../core/localDate';
import { formatMinor } from '../core/money';
import { resetManualFxRates, updateManualFxRate } from '../core/offlineFx';
import {
  ANNOUNCEMENTS, Announcement, PopupItem, buildPopupQueue, normalizePopupState,
  pendingAnnouncement, prunePopupState, tomorrowNineAmMs
} from '../core/popups';
import { quotaPeriodKey } from '../core/quota';
import { isUpcomingReminder, sameReminderSchedules } from '../core/reminders';
import {
  RelayConnectionState, RelayQuotaView, RelayUsageDays, RelayWeekly,
  relayConnectionQuotas, relayConnectionQuotaViews, relayRefreshStatusMessage, relaySourceNotice, relaySyncErrorMessage
} from '../core/relayParse';
import { Season, seasonOf } from '../core/season';
import { SubscriptionTemplate, SUBSCRIPTION_TEMPLATES } from '../core/templates';
import { CUSTOM_TEMPLATE } from '../core/templateBrowsing';
import { termAt } from '../core/terms';
import { isValidTimeZone, localDateInZone } from '../core/timezone';
import {
  DecisionState, FxRate, HarmonyFeatureFlags, ReminderSchedule, Subscription, SubscriptionStatus, WidgetQuota, WidgetSnapshot,
  defaultHarmonyFeatures, normalizeHarmonyFeatures
} from '../core/types';
import { UsageScenarioId } from '../core/mockUsage';
import {
  askNotification, emptyNativeSyncStatus, NativeSyncStatus, openSystemNotificationSettings,
  requestCalendarAccess, sendTestNotification
} from '../platform/NativeReminders';
import { PlacedWidget, listPlacedWidgets, openWidgetManager } from '../platform/WidgetData';
import {
  buildLedgerSnapshot, normalizeQuotaRefreshMin, reconcileRestoredWidgetConfigs, sanitizeWidgetConfigs,
  widgetConfigFor, widgetScopeText
} from '../core/widgetConfig';
import { isSnapshotStale, withStaleness } from '../core/widget';
import { fetchFxRateForDate } from '../platform/FxFetcher';
import { RelayClientError, relayUsageWindow } from '../platform/RelayClient';
import { applyWindowPreferences } from '../platform/WindowControl';
import { hapticSuccess, hapticTap, hapticWarn, setHapticsEnabled, setHapticsForeground } from '../platform/Haptics';
import { pickBackup, saveDocument } from '../platform/LocalFiles';
import { DARK, Layout, LIGHT, Palette, Radius, Spacing, ThemeMode, body, caption, paletteFor } from '../theme/Tokens';
import { action, fmtDateShort, fmtRelativeDays, fmtSoon, NoticeBox, TypographyModifier } from '../components/Ui';
import { FloatingTabBar } from '../components/FloatingTabBar';
import { LegalModal } from '../components/LegalModal';
import { AnnouncementPopupOverlay, ReminderPopupCardModel, ReminderPopupOverlay, UsageGuideOverlay } from '../components/PopupModal';
import {
  EditDraft, makeDraft, SubscriptionEdit, SubscriptionEditor, TemplatePickerSheet
} from '../components/SubscriptionEditor';
import { emptySnapshot } from '../components/WidgetFace';
import { Today, TodayModel, todayModel } from './Today';
import { Subs } from './Subs';
import { SubscriptionDetail } from './SubscriptionDetail';
import { Usage, UsageView, usageView } from './Usage';
import { PlacedWidgetView, Settings, SettingsPanel } from './Settings';

const KIMI_CODE = SUBSCRIPTION_TEMPLATES.find((template) => template.key === 'kimi-code');
const INIT_LEDGER = freshLedger();
const INIT_NOW = Date.now();
const INIT_TODAY = localDateInZone(INIT_NOW, INIT_LEDGER.book.displayZone);
const FX_BACKFILL_BATCH_SIZE = 4;
const FX_BACKFILL_RETRY_MS = 5 * 60_000;

interface FxBackfillEntry {
  target: FxBackfillTarget;
  key: string;
  retryAfter: number;
}

@Entry
@Component
struct Index {
  @StorageProp('systemDark') @Watch('onThemeInputsChanged') systemDark: boolean = false;
  @StorageProp('foregroundTick') @Watch('foreground') foregroundTick: number = 0;
  @StorageProp('launchTab') launchTab: number = 0;
  @StorageProp('launchNonce') @Watch('applyLaunchRoute') launchNonce: number = 0;
  @StorageProp('topAvoidPx') topAvoidPx: number = 0;
  @StorageProp('bottomAvoidPx') bottomAvoidPx: number = 0;
  @StorageProp('leftAvoidPx') leftAvoidPx: number = 0;
  @StorageProp('rightAvoidPx') rightAvoidPx: number = 0;
  @State value: Ledger = INIT_LEDGER;
  @State snapshot: WidgetSnapshot = emptySnapshot();
  @State asOf: number = INIT_NOW;
  @State ready: boolean = false;
  @State readFailure: boolean = false;
  @State legalConsentRequired: boolean = STORE_OFFLINE;
  @State legalDocument: LegalDocumentId | '' = '';
  @State legalError: string = '';
  @State legalExiting: boolean = false;
  @State notice: string = '';
  @State noticeError: boolean = false;
  @State reminderSync: NativeSyncStatus = emptyNativeSyncStatus();
  @State reminderBusy: boolean = false;
  @State widgetCount: number = 0;
  private placedWidgets: PlacedWidget[] = [];
  @State derivedPlaced: PlacedWidgetView[] = [];
  @State showUsageTab: boolean = false;
  @State mainTabsHeight: number = 0;
  @State indicatorPage: TabKey = 'today';
  @State usageGuide: UsageGuideSource | null = null;
  @State usageGuideSaving: boolean = false;
  @State usageGuideError: string = '';
  @State previewDemoUsage: boolean = false;
  @State @Watch('rebuildDetail') detailId: string = '';
  @State detailSubscription: Subscription | null = null;
  @State detailReminders: ReminderSchedule[] = [];
  @State @Watch('onSettingsPanelChanged') settingsPanel: SettingsPanel = '';
  @State seasonPreview: string = '';
  @State popupSession: string = 'unknown';
  @State popupHandled: number = 0;
  @State previewReminder: ReminderPopupCardModel | null = null;
  @State previewAnnouncement: Announcement | null = null;
  @State sheetOpen: boolean = false;
  @State sheetKind: string = 'template';
  @State sheetFromTemplate: boolean = false;
  @State sheetNonce: number = 0;
  @State editDraft: EditDraft = makeDraft(null, null, CUSTOM_TEMPLATE, '');
  @State derivedPalette: Palette = LIGHT;
  @State derivedLayouts: Layouts = sanitizeLayouts();
  @State derivedQuotaSubIds: string[] = [];
  @State derivedUpcomingReminders: ReminderSchedule[] = [];
  @State derivedHarmony: HarmonyFeatureFlags = defaultHarmonyFeatures();
  @State derivedToday: string = INIT_TODAY;
  @State derivedDateSeason: Season = seasonOf(INIT_TODAY, INIT_LEDGER.book.displayZone);
  @State derivedSeason: Season = seasonOf(INIT_TODAY, INIT_LEDGER.book.displayZone);
  @State derivedTodayModel: TodayModel = todayModel(INIT_LEDGER, INIT_TODAY, INIT_NOW);
  @State derivedUsageView: UsageView = usageView(INIT_LEDGER, INIT_NOW, INIT_TODAY);
  @State relayState: RelayConnectionState | null = null;
  @State liveQuotas: WidgetQuota[] = [];
  @State liveQuotaViews: RelayQuotaView[] = [];
  @State relayRefreshing: boolean = false;
  @State usageDays: RelayUsageDays = 7;
  @State usageWindow: RelayWeekly | null = null;
  @State usageWindowLoading: boolean = false;
  @State usageWindowError: string = '';
  private usageWindowVisible: boolean = false;
  private usageWindowRequest: number = 0;
  @State derivedPendingCount: number = 0;
  @State derivedActiveSubs: Subscription[] = [];
  @State derivedHasClaims: boolean = false;
  @State derivedPopupQueue: PopupItem[] = [];
  private publishedLedger: Ledger | null = null;
  private publishedSnapshot: WidgetSnapshot | null = null;
  private publishedRelay: RelayConnectionState | null = null;
  private placedProbeRunning: boolean = false;
  private committedPage: TabKey = 'today';
  private controller?: LedgerController;
  private context?: common.UIAbilityContext;
  private tabsController: TabsController = new TabsController();
  private todayScroller: Scroller = new Scroller();
  private subsScroller: Scroller = new Scroller();
  private subsListScroller: ListScroller = new ListScroller();
  private usageScroller: Scroller = new Scroller();
  private settingsScroller: Scroller = new Scroller();
  private refreshTimer: number = -1;
  private toastTimer: number = -1;
  private widgetWatchTimer: number = -1;
  private alive: boolean = true;
  private refreshFlight: Promise<void> | null = null;
  private relayRefreshFlight: Promise<void> | null = null;
  private relayRefreshTriggersDesktop: boolean = false;
  private fxInFlight: Set<string> = new Set<string>();
  private fxRetryAfter: Map<string, number> = new Map<string, number>();
  private fxBackfillRunning: boolean = false;
  private fxBackfillRequested: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.onThemeInputsChanged();
    if (STORE_OFFLINE) {
      this.legalConsentRequired = !hasAcceptedOfflinePrivacy(readLegalConsentSync(this.context), STORE_OFFLINE);
      if (this.legalConsentRequired) return;
    }
    this.startLedger(this.context);
  }

  private acceptLegalConsent(): void {
    const context = this.context;
    if (!context || !this.legalConsentRequired || this.legalExiting) return;
    try {
      writeLegalConsentSync(context, OFFLINE_POLICY_VERSION);
    } catch (_) {
      this.legalError = '无法保存同意状态，请重试。';
      return;
    }
    this.legalError = '';
    this.legalConsentRequired = false;
    this.startLedger(context);
  }

  private async declineLegalConsent(): Promise<void> {
    const context = this.context;
    if (!context || !this.legalConsentRequired || this.legalExiting) return;
    this.legalExiting = true;
    this.legalError = '';
    try {
      await context.terminateSelf();
    } catch (_) {
      this.legalError = '无法退出，请重试。';
      this.legalExiting = false;
    }
  }

  private startLedger(context: common.UIAbilityContext): void {
    this.controller = new LedgerController(context, (value, snapshot, reminders, relayState) => {
      if (!this.alive) return;
      if (this.reminderSync !== reminders) this.reminderSync = reminders;
      const ledgerChanged = value !== this.publishedLedger || snapshot !== this.publishedSnapshot;
      if (!ledgerChanged && relayState === this.publishedRelay && this.ready) return;
      const previousRelay = this.publishedRelay;
      this.publishedLedger = value;
      this.publishedSnapshot = snapshot;
      this.publishedRelay = relayState;
      const firstLoad = !this.ready;
      const usageEnabled = !STORE_OFFLINE && value.usageTabEnabled === true;
      if (usageEnabled !== this.showUsageTab) {
        this.selectUsageWindow(null);
        this.tabsController = new TabsController();
        this.previewDemoUsage = false;
        if (!usageEnabled && !this.usageGuideSaving) this.usageGuide = null;
        this.committedPage = visiblePage(this.committedPage, usageEnabled);
        this.indicatorPage = this.committedPage;
        this.showUsageTab = usageEnabled;
      }
      if (firstLoad && this.launchNonce > 0) {
        this.committedPage = visiblePage(tabKeyAt(this.launchTab, true) ?? 'today', usageEnabled);
        this.indicatorPage = this.committedPage;
      }
      const zoneChanged = this.value.book.displayZone !== value.book.displayZone;
      if (ledgerChanged) {
        this.value = value;
        setHapticsEnabled(value.hapticsEnabled === true);
        this.snapshot = snapshot;
      }
      this.relayState = relayState;
      if (previousRelay?.connectionId !== relayState?.connectionId || relayState?.state === 'auth_required') {
        this.usageWindowRequest++;
        this.usageWindow = null;
        this.usageWindowLoading = false;
        this.usageWindowError = '';
      }
      if (relayState?.state === 'paired' && (zoneChanged || previousRelay?.state !== 'paired' ||
        previousRelay?.weeklyCache !== relayState.weeklyCache)) {
        this.loadUsageWindow();
      }
      this.asOf = Date.now();
      this.ready = true;
      this.readFailure = false;
      if (firstLoad && this.committedPage === 'usage') this.showUsageGuide('usage');
      if (ledgerChanged) this.rebuildLedgerInputs(value);
      this.rebuildDerived();
      this.syncWindowProps();
      if (this.popupSession === 'unknown') {
        this.popupSession = this.derivedPopupQueue.length > 0 ? 'reminders' : 'announcement';
      }
    });
    this.refreshWidgetCount();
    this.refreshNow(0, true);
    this.startRefreshTimer();
  }

  onPageShow(): void {
    setHapticsForeground(true);
    this.syncWindowProps();
    if (!this.legalConsentRequired) this.startRefreshTimer();
  }

  onPageHide(): void {
    setHapticsForeground(false);
    this.stopRefreshTimer();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.stopRefreshTimer();
    this.stopWidgetWatch();
    if (this.toastTimer !== -1) clearTimeout(this.toastTimer);
  }

  private startRefreshTimer(): void {
    if (this.refreshTimer !== -1) return;
    this.refreshTimer = setInterval(() => { this.timerTick(); }, 60000);
  }

  private stopRefreshTimer(): void {
    if (this.refreshTimer !== -1) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = -1;
    }
  }

  private applyLaunchRoute(): void {
    // Launch arguments retain the legacy four-tab numbering regardless of the visible tabs.
    const target = tabKeyAt(this.launchTab, true);
    if (this.ready && target !== undefined) {
      if (this.sheetOpen) {
        this.sheetNonce += 1;
        this.sheetFromTemplate = false;
        this.sheetOpen = false;
      }
      this.switchPage(target);
    }
  }

  private rebuildLedgerInputs(value: Ledger): void {
    this.derivedPalette = paletteFor(value.theme, this.systemDark);
    const harmony = normalizeHarmonyFeatures(value.harmonyFeatures);
    const previous = this.derivedHarmony;
    if (harmony.immersiveMaterial !== previous.immersiveMaterial || harmony.pointLight !== previous.pointLight ||
      harmony.immersiveScroll !== previous.immersiveScroll || harmony.springOverscroll !== previous.springOverscroll) {
      this.derivedHarmony = harmony;
    }
    const layouts = sanitizeLayouts(value.layouts, value.quotaLayout);
    const current = this.derivedLayouts;
    if (layouts.today !== current.today || layouts.subs !== current.subs ||
      layouts.usage !== current.usage || layouts.widgets !== current.widgets) this.derivedLayouts = layouts;
    this.derivedActiveSubs = value.book.subscriptions.filter((sub) => !sub.deletedAtUtc);
    this.derivedHasClaims = value.claims.some((c) => !c.scenario || c.scenario === value.usageScenario);
    this.rebuildDetail();
    this.buildPlaced();
  }

  private rebuildDetail(): void {
    const sub = this.detailId ? this.findSubscription(this.detailId) : undefined;
    this.detailSubscription = sub ?? null;
    this.detailReminders = sub ? this.value.reminders.filter((row) => row.subscriptionId === sub.id) : [];
  }

  private updatePreviewSeason(): void {
    const preview = this.seasonPreview;
    this.derivedSeason = preview === 'spring' || preview === 'summer' || preview === 'autumn' || preview === 'winter'
      ? preview : this.derivedDateSeason;
  }

  private rebuildDerived(): void {
    const val = this.value;
    const now = this.asOf;
    const todayStr = localDateInZone(now, val.book.displayZone);
    const uv = usageView(val, now, todayStr);
    const tm = todayModel(val, todayStr, now);
    this.derivedToday = todayStr;
    this.derivedDateSeason = seasonOf(todayStr, val.book.displayZone);
    this.updatePreviewSeason();
    this.derivedTodayModel = tm;
    this.derivedUsageView = uv;
    this.liveQuotaViews = this.relayState ? relayConnectionQuotaViews(this.relayState, now, val.dismissedQuotas) : [];
    this.liveQuotas = this.liveQuotaViews.map((row) => row.quota);
    const quotaIds = this.relayState ? [] : uv.quotaRows.map((row) => row.subscription.id).sort();
    if (quotaIds.length !== this.derivedQuotaSubIds.length ||
      quotaIds.some((id, index) => id !== this.derivedQuotaSubIds[index])) this.derivedQuotaSubIds = quotaIds;
    const upcoming = val.reminders.filter((row) => isUpcomingReminder(row, now, todayStr))
      .sort((a, b) => Date.parse(a.fireAtUtc) - Date.parse(b.fireAtUtc));
    if (!sameReminderSchedules(upcoming, this.derivedUpcomingReminders)) this.derivedUpcomingReminders = upcoming;
    this.derivedPendingCount = this.ready ? tm.pending.length : 0;
    this.derivedPopupQueue = this.ready
      ? buildPopupQueue(
        val.book.subscriptions,
        this.relayState || !this.showUsageTab ? [] : uv.quotaRows,
        now,
        val.book.displayZone,
        todayStr,
        normalizePopupState(val.popupState)
      )
      : [];
  }

  private onThemeInputsChanged(): void {
    this.derivedPalette = paletteFor(this.value.theme, this.systemDark);
    this.syncWindowProps();
  }

  private isDarkActive(): boolean {
    return this.value.theme === 'dark' || (this.value.theme === 'system' && this.systemDark);
  }

  private syncWindowProps(): void {
    applyWindowPreferences(this.derivedHarmony.immersiveScroll, this.isDarkActive());
  }

  private setHarmonyFeatures(patch: Partial<HarmonyFeatureFlags>): void {
    this.write((draft) => {
      const cur = normalizeHarmonyFeatures(draft.harmonyFeatures);
      draft.harmonyFeatures = {
        immersiveMaterial: patch.immersiveMaterial !== undefined ? patch.immersiveMaterial : cur.immersiveMaterial,
        pointLight: patch.pointLight !== undefined ? patch.pointLight : cur.pointLight,
        immersiveScroll: patch.immersiveScroll !== undefined ? patch.immersiveScroll : cur.immersiveScroll,
        springOverscroll: patch.springOverscroll !== undefined ? patch.springOverscroll : cur.springOverscroll
      };
    }).then(() => {
      this.syncWindowProps();
    }).catch(() => this.status('无法保存，请核对输入与存储后重试', true));
  }

  private pxToVpSafe(px: number): number {
    if (!Number.isFinite(px) || px <= 0) return 0;
    try {
      const vp = this.getUIContext().px2vp(px);
      return Number.isFinite(vp) && vp > 0 ? vp : 0;
    } catch (_) {
      return 0;
    }
  }

  private topAvoidVp(): number {
    return this.derivedHarmony.immersiveScroll ? this.pxToVpSafe(this.topAvoidPx) : 0;
  }

  private bottomAvoidVp(): number {
    return this.derivedHarmony.immersiveScroll ? this.pxToVpSafe(this.bottomAvoidPx) : 0;
  }

  private leftAvoidVp(): number {
    return this.derivedHarmony.immersiveScroll ? this.pxToVpSafe(this.leftAvoidPx) : 0;
  }

  private rightAvoidVp(): number {
    return this.derivedHarmony.immersiveScroll ? this.pxToVpSafe(this.rightAvoidPx) : 0;
  }

  private selectUsageWindow(days: RelayUsageDays | null): void {
    this.usageWindowVisible = days !== null;
    if (days === null) {
      this.usageWindowRequest++;
      this.usageWindowLoading = false;
      return;
    }
    this.usageDays = days;
    this.loadUsageWindow();
  }

  private async loadUsageWindow(): Promise<void> {
    const state = this.relayState;
    const context = this.context;
    if (!this.usageWindowVisible || this.previewDemoUsage || !context || state?.state !== 'paired') return;
    const request = ++this.usageWindowRequest;
    this.usageWindowLoading = true;
    this.usageWindowError = '';
    try {
      const snapshot = await relayUsageWindow(context, state, this.usageDays, this.value.book.displayZone);
      if (this.alive && request === this.usageWindowRequest) this.usageWindow = snapshot;
    } catch (error) {
      if (!this.alive || request !== this.usageWindowRequest) return;
      const status = error instanceof RelayClientError ? error.httpStatus : undefined;
      if (status === 400 || status === 404) {
        this.usageWindowError = '当前 Relay 版本暂不支持按日用量';
      } else if (status === 413) {
        this.usageWindowError = '此时段记录过多，可切换至较短时段';
      } else {
        this.usageWindowError = '读取失败，可再次同步重试';
      }
    } finally {
      if (this.alive && request === this.usageWindowRequest) this.usageWindowLoading = false;
    }
  }

  private syncRelay(showResult: boolean = true, triggerDesktop: boolean = false): Promise<void> {
    if (STORE_OFFLINE) return Promise.resolve();
    if (this.relayRefreshFlight && (!triggerDesktop || this.relayRefreshTriggersDesktop)) return this.relayRefreshFlight;
    const controller = this.controller;
    if (!controller) return Promise.resolve();
    this.relayRefreshing = true;
    const flight: Promise<void> = this.runRelaySync(controller, showResult, triggerDesktop).finally(() => {
      if (this.relayRefreshFlight === flight) {
        this.relayRefreshing = false;
        this.relayRefreshFlight = null;
        this.relayRefreshTriggersDesktop = false;
      }
    });
    this.relayRefreshFlight = flight;
    this.relayRefreshTriggersDesktop = triggerDesktop;
    return flight;
  }

  private async runRelaySync(controller: LedgerController, showResult: boolean, triggerDesktop: boolean): Promise<void> {
    try {
      const refresh = await controller.syncRelayNow(true, undefined, triggerDesktop);
      // A completed desktop refresh can still leave a readable, narrower window if the legacy read failed.
      if (triggerDesktop && this.relayState?.state === 'paired' && this.relayState.lastError) this.loadUsageWindow();
      if (showResult) {
        const state = this.relayState;
        if (!state) {
          this.status('尚未配对 Relay 同步服务');
        } else if (state.state === 'auth_required' || state.lastError === 'network') {
          this.status(relaySyncErrorMessage(state), true);
        } else if (state.lastError) {
          this.status(`Relay 同步失败（${state.lastError}），请稍后重试`, true);
        } else if (refresh) {
          this.status(relayRefreshStatusMessage(refresh), refresh.status === 'failed' || refresh.status === 'trigger_error');
        } else if (triggerDesktop && state.weeklyCache) {
          this.status('当前 Relay 不支持触发电脑采集，已读取 Relay 用量');
        } else if (state.weeklyCache) {
          this.status(relaySourceNotice(state, this.value.book.displayZone) || 'Relay 已同步');
        } else {
          this.status('Relay 尚未完成同步，请稍后重试', true);
        }
      }
    } catch (_) {
      this.status('Relay 同步状态保存失败，请重试', true);
    }
  }

  private canvasTint(alpha: string): string {
    return '#' + alpha + this.derivedPalette.bgCanvas.substring(1);
  }

  private topTintAlpha(middle: boolean): string {
    if (!this.derivedHarmony.immersiveMaterial) return middle ? '66' : 'D1';
    const dark = this.derivedPalette.bgCanvas === DARK.bgCanvas;
    return middle ? (dark ? '1F' : '1A') : (dark ? '5C' : '4D');
  }

  private today(): string {
    return this.derivedToday;
  }

  private activePopupQueue(): PopupItem[] {
    return this.derivedPopupQueue;
  }

  private ackPopupItem(item: PopupItem): void {
    const now = Date.now();
    this.popupHandled += 1;
    this.act((draft) => {
      const state = prunePopupState(normalizePopupState(draft.popupState), now);
      if (item.kind === 'quota') {
        state.quota[quotaPeriodKey(item.assessment.reading)] = {
          level: item.level,
          resetAtUtc: item.assessment.resetAtUtc
        };
      } else {
        for (const id of item.reminderIds) {
          state.ack[id] = now;
        }
        const nextSnooze: Record<string, number> = {};
        for (const k of Object.keys(state.snooze)) {
          if (k !== item.key) nextSnooze[k] = state.snooze[k];
        }
        state.snooze = nextSnooze;
      }
      draft.popupState = state;
    });
  }

  private snoozePopupItem(item: PopupItem): void {
    if (item.kind === 'quota') return;
    const now = Date.now();
    const until = tomorrowNineAmMs(now, this.value.book.displayZone);
    this.popupHandled += 1;
    this.act((draft) => {
      const state = prunePopupState(normalizePopupState(draft.popupState), now);
      state.snooze[item.key] = until;
      draft.popupState = state;
    }, '将于明天 09:00 再次提醒');
  }

  private markAllAnnouncementsSeen(): void {
    this.act((draft) => {
      const prev = Array.isArray(draft.seenAnnouncements) ? draft.seenAnnouncements.slice() : [];
      for (const a of ANNOUNCEMENTS) {
        if (!prev.includes(a.id)) prev.push(a.id);
      }
      draft.seenAnnouncements = prev;
    });
  }

  private reminderCardFor(item: PopupItem, total: number): ReminderPopupCardModel {
    const pos = total > 1 ? `${this.popupHandled + 1} / ${total}` : '';
    const today = this.today();
    const zone = this.value.book.displayZone;
    if (item.kind === 'quota') {
      const a = item.assessment;
      const win = a.reading.window === 'monthly' ? '本月' : '本周';
      const pct = Math.round((a.remainingFraction ?? 0) * 100);
      const tone: 'danger' | 'warning' = item.level === 3 ? 'danger' : 'warning';
      let title = `${item.sub.name} ${win}额度只剩 ${pct}%`;
      if (item.level === 3) {
        title = `${item.sub.name} ${win}额度已用完`;
      } else if (item.level === 2 && a.runsOutAtUtc) {
        const etaMs = Date.parse(a.runsOutAtUtc);
        title = Number.isFinite(etaMs) && etaMs <= this.asOf
          ? `${item.sub.name} 按上次速度可能已用完`
          : `${item.sub.name} 照现在速度${fmtSoon(a.runsOutAtUtc, zone, this.asOf, false)}用完`;
      }
      return {
        icon: $r('sys.symbol.waveform_path_ecg_square'),
        tone: tone,
        eyebrow: `套餐额度 · ${win}`,
        title: title,
        detail: `${win}还剩 ${pct}% · ${fmtSoon(a.resetAtUtc, zone, this.asOf)} 重置`,
        hasBar: true,
        barRatio: a.remainingFraction ?? 0,
        barTone: tone,
        primaryLabel: '查看额度',
        primaryExternal: false,
        secondaryLabel: '知道了',
        canSnooze: false,
        position: pos
      };
    }

    const days = diffDays(today, item.occurrence);
    const when = fmtRelativeDays(days);
    const sub = item.sub;
    const term = termAt(sub.id, this.value.book.terms, item.kind === 'cancel_by' ? sub.nextRenewalLocalDate : item.occurrence);
    const amountSuffix = term ? ` ${formatMinor(term.amountMinor, term.currency)}` : '';
    if (item.kind === 'cancel_by') {
      // CRITICAL account-safety rule: NEVER allow direct external link for Claude/Anthropic
      const safeExternal = !STORE_OFFLINE && !!sub.cancelActionUrl && !!safeActionUrl(sub.cancelActionUrl) &&
        !isRestrictedDirectOpenUrl(sub.cancelActionUrl);
      return {
        icon: $r('sys.symbol.hourglass'),
        tone: 'warning',
        eyebrow: `取消截止 · ${when}`,
        title: `${sub.name} ${when}是最后取消日`,
        detail: `不取消将于 ${fmtDateShort(sub.nextRenewalLocalDate, today)} 续费${amountSuffix}`,
        hasBar: false,
        barRatio: 0,
        barTone: 'warning',
        primaryLabel: safeExternal ? '去取消' : '查看订阅',
        primaryExternal: safeExternal,
        secondaryLabel: '留用',
        canSnooze: true,
        position: pos
      };
    }

    return {
      icon: $r('sys.symbol.calendar'),
      tone: 'neutral',
      eyebrow: `续费 · ${when}`,
      title: `${sub.name} ${when}续费`,
      detail: `${fmtDateShort(item.occurrence, today)} 预计扣款${amountSuffix}`,
      hasBar: false,
      barRatio: 0,
      barTone: 'neutral',
      primaryLabel: '知道了',
      primaryExternal: false,
      secondaryLabel: '查看订阅',
      canSnooze: true,
      position: pos
    };
  }

  private harmonyFlags(): HarmonyFeatureFlags {
    return this.derivedHarmony;
  }

  private findSubscription(id: string): Subscription | undefined {
    return this.value.book.subscriptions.find((item) => item.id === id && !item.deletedAtUtc);
  }

  private scrollerFor(key: TabKey): Scroller {
    if (key === 'subs') return this.subsScroller;
    if (key === 'usage') return this.usageScroller;
    if (key === 'settings') return this.settingsScroller;
    return this.todayScroller;
  }

  private refreshWidgetCount(): void {
    listPlacedWidgets().then((list) => {
      if (this.alive) this.applyPlaced(list);
    }).catch(() => {});
  }

  private applyPlaced(list: PlacedWidget[]): void {
    if (list.length === this.placedWidgets.length && list.every((widget, index) => {
      const previous = this.placedWidgets[index];
      return widget.formId === previous.formId && widget.formName === previous.formName && widget.layout === previous.layout;
    })) return;
    this.placedWidgets = list;
    this.widgetCount = list.length;
    this.buildPlaced();
  }

  /** The system add-card sheet closes without a page event, so look for the new card for a minute. */
  private watchPlacedWidgets(): void {
    this.stopWidgetWatch();
    const before = new Set<string>(this.placedWidgets.map((w) => w.formId));
    let tries = 0;
    this.widgetWatchTimer = setInterval(() => {
      if (++tries > 30) {
        this.stopWidgetWatch();
        return;
      }
      if (this.placedProbeRunning) return;
      const timer = this.widgetWatchTimer;
      this.placedProbeRunning = true;
      listPlacedWidgets().then((list) => {
        if (!this.alive || timer !== this.widgetWatchTimer || !list.some((w) => !before.has(w.formId))) return;
        this.stopWidgetWatch();
        this.applyPlaced(list);
      }).catch(() => {}).finally(() => { this.placedProbeRunning = false; });
    }, 2000);
  }

  private stopWidgetWatch(): void {
    if (this.widgetWatchTimer !== -1) {
      clearInterval(this.widgetWatchTimer);
      this.widgetWatchTimer = -1;
    }
  }

  /** The Relay snapshot of plan limits, or null without a connection. */
  private relayQuotas(now: number): WidgetQuota[] | null {
    return this.relayState ? relayConnectionQuotas(this.relayState, now, this.value.dismissedQuotas) : null;
  }

  /** A widget snapshot over every subscription (ids = null) or over only some, for previews. */
  private scopedSnapshot(ids: string[] | null, now: number = Date.now(),
    quotas: WidgetQuota[] | null = this.relayQuotas(now)): WidgetSnapshot {
    if (!ids) {
      return isSnapshotStale(this.snapshot, now) === this.snapshot.stale ? this.snapshot
        : withStaleness(JSON.parse(JSON.stringify(this.snapshot)) as WidgetSnapshot, now);
    }
    const v = this.value;
    return withStaleness(buildLedgerSnapshot(v.book, v.usageScenario, now, Math.max(0, v.widgetRevision - 1),
      quotas, ids, this.derivedLayouts.widgets, v.dismissedQuotas), now);
  }

  /** The placed cards with the design, scope and snapshot each one shows. */
  private buildPlaced(): void {
    if (this.placedWidgets.length === 0 && this.derivedPlaced.length === 0) return;
    const configs = this.value.widgetConfigs ?? [];
    const now = Date.now();
    const quotas = this.relayQuotas(now);
    const snapshots = new Map<string, WidgetSnapshot>();
    this.derivedPlaced = this.placedWidgets.map((w: PlacedWidget): PlacedWidgetView => {
      const config = widgetConfigFor(configs, w.formId);
      const ids = config?.subscriptionIds ?? null;
      const scope = widgetScopeText(ids, this.value.book.subscriptions);
      const key = ids ? JSON.stringify(ids) : '';
      const snapshot = snapshots.get(key) ?? this.scopedSnapshot(ids, now, quotas);
      snapshots.set(key, snapshot);
      return {
        formId: w.formId, layout: w.layout, style: config?.style ?? w.addedStyle, ids: ids,
        snapshot: snapshot, scope: scope.text, scopeMissing: scope.missing
      };
    });
  }

  private async saveWidgetConfig(formId: string, style: WidgetStyle, ids: string[] | null): Promise<void> {
    let target = this.placedWidgets.find((widget) => widget.formId === formId);
    try {
      const placed = await listPlacedWidgets();
      if (!this.alive) return;
      target = placed.find((widget) => widget.formId === formId);
      if (!target) {
        this.status('这张卡片已从桌面移除');
        this.refreshWidgetCount();
        return;
      }
    } catch (_) {}
    if (!this.alive) return;
    this.act((draft) => {
      const kept = sanitizeWidgetConfigs(draft.widgetConfigs).filter((config) => config.formId !== formId);
      if (style !== target?.addedStyle || ids !== null) kept.push({ formId: formId, style: style, subscriptionIds: ids });
      draft.widgetConfigs = kept;
    }, '已保存小组件');
  }

  private onSettingsPanelChanged(): void {
    if (this.settingsPanel === 'widgets') this.buildPlaced();
  }

  private quotaWidgetPlaced(): boolean {
    return this.derivedPlaced.some((w) => w.style === 'quota');
  }

  /** Puts a 2×2 quota card on the home screen (unless one is there) and opens the widgets panel. */
  private toQuotaWidget(): void {
    if (!this.quotaWidgetPlaced()) this.addWidgetToDesktop('quota', 'small');
    this.switchPage('settings', 'widgets');
  }

  /** Refresh triggered by the clock: syncs the Relay only at the interval chosen in settings. */
  private timerTick(): void {
    const minutes = normalizeQuotaRefreshMin(this.value.quotaAutoRefreshMin);
    this.refreshNow(minutes === 0 ? RELAY_SYNC_SKIP : minutes * 60_000, true);
  }

  /** Coming back to the app: refreshes plan limits when the last attempt is over a minute old. */
  private foreground(): void {
    if (this.legalConsentRequired) return;
    this.refreshWidgetCount();
    this.refreshNow(60_000, true);
  }

  private refreshNow(relayIntervalMs: number, refreshFx: boolean = false): Promise<void> {
    const controller = this.controller;
    if (!this.alive || !controller) return Promise.resolve();
    if (this.refreshFlight) {
      if (refreshFx && this.ready) this.refreshFxRates();
      return this.refreshFlight;
    }
    const previous = this.publishedLedger;
    const flight = controller.refresh(relayIntervalMs).then(() => {
      if (!this.alive) return;
      if (this.ready && this.publishedLedger === previous) {
        this.asOf = Date.now();
        this.rebuildDerived();
        if (this.settingsPanel === 'widgets') this.buildPlaced();
      }
      if (refreshFx) this.refreshFxRates();
    }).catch(() => {
      if (!this.alive) return;
      if (!this.ready) this.readFailure = true;
      else this.status('账本刷新失败，请重试', true);
    }).finally(() => {
      this.refreshFlight = null;
    });
    this.refreshFlight = flight;
    return flight;
  }

  private dismissQuota(periodKey: string): void {
    hapticTap();
    this.controller?.dismissQuota(periodKey, !this.relayState || this.previewDemoUsage).then(() => {
      this.status('已隐藏结束周期的额度');
    }).catch((error: Error) => this.status(error.message || '隐藏额度失败，请重试', true));
  }

  private async write(change: LedgerAction): Promise<void> {
    if (!this.controller || !this.ready) throw new Error('请先读取本地账本');
    await this.controller.mutate(change);
  }

  private act(change: LedgerAction, message: string = ''): void {
    this.write(change).then(() => {
      if (message) this.status(message);
    }).catch(() => this.status('无法保存，请核对输入与存储后重试', true));
  }

  private status(text: string, error: boolean = false): void {
    if (!this.alive) return;
    this.notice = text;
    this.noticeError = error;
    if (this.toastTimer !== -1) clearTimeout(this.toastTimer);
    if (text.length > 0) {
      this.toastTimer = setTimeout(() => {
        if (this.alive) this.notice = '';
        this.toastTimer = -1;
      }, 3000);
    }
  }

  private closeSubsSwipes(): void {
    try {
      this.subsListScroller.closeAllSwipeActions();
    } catch (_) {}
  }

  private showUsageGuide(source: UsageGuideSource): boolean {
    if (!shouldShowUsageGuide(source, this.showUsageTab, this.value.usageGuideSeen, this.relayState !== null)) {
      return false;
    }
    this.usageGuideError = '';
    this.usageGuide = source;
    return true;
  }

  private toggleUsage(enabled: boolean): void {
    if (STORE_OFFLINE) return;
    if (enabled === this.showUsageTab || (enabled && this.showUsageGuide('toggle'))) return;
    this.act((draft) => { draft.usageTabEnabled = enabled; });
  }

  private closeUsageGuide(): void {
    if (!this.usageGuideSaving) this.usageGuide = null;
  }

  private async finishUsageGuide(configure: boolean): Promise<void> {
    if (STORE_OFFLINE || this.usageGuideSaving) return;
    this.usageGuideError = '';
    this.usageGuideSaving = true;
    try {
      if (!this.showUsageTab || this.value.usageGuideSeen !== true) {
        await this.write((draft) => {
          draft.usageTabEnabled = true;
          draft.usageGuideSeen = true;
        });
      }
      if (!this.alive) return;
      this.previewDemoUsage = !configure && this.relayState !== null;
      this.usageGuide = null;
      if (configure) this.switchPage('settings', 'relay');
      else this.switchPage('usage');
    } catch (_) {
      if (this.alive) this.usageGuideError = '无法保存用量设置，请重试';
    } finally {
      this.usageGuideSaving = false;
    }
  }

  private switchPage(requested: TabKey, panel: SettingsPanel = ''): void {
    const key = visiblePage(requested, this.showUsageTab);
    const samePage = this.committedPage === key;
    this.settingsPanel = key === 'settings' ? panel : '';
    if (samePage) {
      if (key === 'subs' && this.detailId) {
        this.detailId = '';
      } else if (key === 'subs') {
        this.closeSubsSwipes();
        this.subsListScroller.scrollEdge(Edge.Top);
      } else {
        this.scrollerFor(key).scrollEdge(Edge.Top);
      }
      return;
    }
    if (this.committedPage === 'subs') this.closeSubsSwipes();
    this.detailId = '';
    this.committedPage = key;
    this.indicatorPage = key;
    this.tabsController.changeIndex(tabIndexOf(key, this.showUsageTab));
    if (key === 'usage') this.showUsageGuide('usage');
    if (key === 'settings') this.refreshWidgetCount();
  }

  private showDetail(id: string): void {
    if (this.committedPage !== 'subs') this.switchPage('subs');
    this.detailId = id;
    this.subsScroller.scrollEdge(Edge.Top);
  }

  private setHaptics(enabled: boolean): void {
    this.write((draft) => {
      draft.hapticsEnabled = enabled;
    }).then(() => {
      setHapticsEnabled(enabled);
      if (enabled) hapticTap();
      this.status(enabled ? '已开启触感反馈（底部切换保持静音）' : '已关闭触感反馈');
    }).catch(() => this.status('无法保存，请核对输入与存储后重试', true));
  }

  private commitDecision(id: string, next: DecisionState, message: string = ''): void {
    this.act((draft) => {
      const row = draft.book.subscriptions.find((sub) => sub.id === id && !sub.deletedAtUtc);
      if (row) {
        row.decisionState = next;
        row.updatedAtUtc = new Date().toISOString();
      }
    }, message);
  }

  private decision(id: string, next: DecisionState): void {
    const existing = this.findSubscription(id);
    if (!existing) return;
    if (existing.decisionState === next) return;

    if (next === 'cancel_planned') {
      hapticTap();
      this.commitDecision(id, next);
      const reminderTarget = existing.cancelByLocalDate
        ? `最后可取消日（${fmtDateShort(existing.cancelByLocalDate, this.today())}）`
        : `下次续费日（${fmtDateShort(existing.nextRenewalLocalDate, this.today())}）`;
      this.getUIContext().showAlertDialog({
        title: `已标记「${existing.name}」为计划退订`,
        message: `该项会收起到「已决定」，你仍可展开查看或修改。${reminderTarget}的提醒会保留。`,
        confirm: {
          value: '知道了',
          action: () => {}
        }
      });
      return;
    }

    if (next === 'cancel_confirmed') {
      hapticWarn();
      this.getUIContext().showAlertDialog({
        title: `确认「${existing.name}」已退订？`,
        message: '确认后该项将收起至「已决定」列表，后续不再发送该订阅的续费与取消提醒；随时可展开修改状态。',
        primaryButton: { value: '取消', action: () => {} },
        secondaryButton: {
          value: '确认已退',
          fontColor: this.derivedPalette.statusDanger,
          action: () => {
            this.commitDecision(id, 'cancel_confirmed', `已确认「${existing.name}」退订，后续不再提醒`);
          }
        }
      });
      return;
    }

    hapticTap();
    this.commitDecision(id, next);
  }

  private updateSubStatus(id: string, next: SubscriptionStatus): void {
    hapticTap();
    this.act((draft) => {
      const row = draft.book.subscriptions.find((sub) => sub.id === id && !sub.deletedAtUtc);
      if (row) {
        row.status = next;
        row.updatedAtUtc = new Date().toISOString();
      }
    }, next === 'paused' ? '已暂停订阅' : '已恢复订阅');
  }

  private openTemplates(): void {
    hapticTap();
    this.sheetFromTemplate = true;
    this.sheetKind = 'template';
    this.sheetNonce += 1;
    this.sheetOpen = true;
  }

  private edit(item: SubscriptionTemplate, existing: Subscription | null = null): void {
    const day = localDateInZone(this.asOf, existing?.billingZone ?? item.billingZone);
    const term = existing ? termAt(existing.id, this.value.book.terms, day) : null;
    const iconFile = existing ? subscriptionIconFile(this.value.subscriptionIcons, existing.id) : '';
    this.editDraft = makeDraft(existing, term, item, day, iconFile);
    this.sheetFromTemplate = false;
    this.sheetKind = 'subscription';
    this.sheetNonce += 1;
    this.sheetOpen = true;
  }

  private async saveSubscription(edit: SubscriptionEdit, iconFile: string): Promise<void> {
    const nonce = this.sheetNonce;
    const isEditing = this.value.book.subscriptions.some((r) => r.id === edit.subscription.id);
    await this.write((draft) => {
      const sub = edit.subscription;
      const previous = draft.book.subscriptions.find((row) => row.id === sub.id);
      if (previous?.deletedAtUtc) throw new Error('该订阅已删除');
      const iconFiles = draft.subscriptionIcons ?? [];
      if (iconFile !== subscriptionIconFile(iconFiles, sub.id)) {
        if (iconFile && !customIconExists(this.context?.filesDir ?? '', iconFile)) {
          throw new Error('图标文件不可用，请重新选择图片');
        }
        draft.subscriptionIcons = iconFiles.filter((row) => row.subscriptionId !== sub.id);
        if (iconFile) draft.subscriptionIcons.push({ subscriptionId: sub.id, filename: iconFile });
      }
      if (previous) sub.decisionState = previous.decisionState;
      draft.book.subscriptions = draft.book.subscriptions.filter((row) => row.id !== sub.id).concat([sub]);
      if (edit.termChanged) {
        const current = termAt(sub.id, draft.book.terms, edit.term.effectiveFromLocalDate);
        if (!current || current.amountMinor !== edit.term.amountMinor || current.currency !== edit.term.currency ||
          current.cycleUnit !== edit.term.cycleUnit || current.cycleInterval !== edit.term.cycleInterval) {
          draft.book.terms = draft.book.terms.filter((t) => t.subscriptionId !== sub.id ||
            t.effectiveFromLocalDate !== edit.term.effectiveFromLocalDate).concat([edit.term]);
        }
      }
    });
    if (!this.alive) return;
    hapticSuccess();
    if (this.sheetNonce === nonce) {
      this.sheetOpen = false;
      this.showDetail(edit.subscription.id);
    }
    this.status(isEditing ? '已保存修改' : `已添加「${edit.subscription.name}」`);
    const targetCurrency = this.value.book.displayCurrency;
    const subCurrency = edit.term.currency;
    if (subCurrency !== targetCurrency) {
      const today = this.today();
      const rawDate = isValidLocalDate(edit.term.effectiveFromLocalDate) ? edit.term.effectiveFromLocalDate : today;
      const targetDate = rawDate <= today ? rawDate : today;
      this.autoFetchFxForPair(subCurrency, targetCurrency, targetDate);
    }
    this.refreshFxRates();
  }

  private removeSubscription(id: string): void {
    hapticWarn();
    this.getUIContext().showAlertDialog({
      title: '删除此订阅？',
      message: '会移出续费与提醒列表。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: {
        value: '删除',
        fontColor: this.derivedPalette.statusDanger,
        action: () => {
          this.write((draft) => {
            const row = draft.book.subscriptions.find((sub) => sub.id === id);
            if (row) row.deletedAtUtc = new Date().toISOString();
            draft.claims = draft.claims.filter((claim) => claim.subscriptionId !== id);
          }).then(() => {
            this.detailId = '';
            this.status('订阅已删除');
          }).catch(() => this.status('删除失败，请重试', true));
        }
      }
    });
  }

  private confirmClearAll(): void {
    hapticWarn();
    this.getUIContext().showAlertDialog({
      title: '清空本机账本记录？',
      message: '将删除本机的订阅、价格版本、汇率、实付及其附属记录和自定义图标，保留外观' +
        (STORE_OFFLINE ? '与合规同意状态' : '') + '。此操作无法撤销，建议先导出备份。',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: {
        value: '清空',
        fontColor: this.derivedPalette.statusDanger,
        action: () => {
          this.act((draft) => {
            draft.book.subscriptions = [];
            draft.subscriptionIcons = [];
            draft.book.terms = [];
            draft.book.fxRates = [];
            draft.book.payments = [];
            draft.claims = [];
          }, '已清空本机账本记录');
        }
      }
    });
  }

  private async openLink(input: string): Promise<void> {
    if (STORE_OFFLINE) return;
    if (isRestrictedDirectOpenUrl(input)) {
      hapticWarn();
      this.status('为保护账号安全，已禁止直接跳转 Claude 官网', true);
      return;
    }
    const url = safeActionUrl(input);
    if (!url || !this.context) {
      this.status('退订链接无效', true);
      return;
    }
    try {
      await this.context.openLink(url, { appLinkingOnly: false });
    } catch (_) {
      this.status('系统未能打开此链接', true);
    }
  }

  private setDisplay(currency: string, zone: string): void {
    const normalized = zone.trim();
    if (!isValidTimeZone(normalized)) {
      this.status('请输入有效的 IANA 时区，例如 Asia/Shanghai', true);
      return;
    }
    this.write((draft) => {
      draft.book.displayCurrency = currency;
      draft.book.displayZone = normalized;
    }).then(() => {
      this.status('显示设置已保存');
      this.refreshFxRates();
    }).catch(() => this.status('无法保存，请核对输入与存储后重试', true));
  }

  private async autoFetchFxForPair(base: string, quote: string, targetDate: string): Promise<void> {
    if (STORE_OFFLINE) return;
    const today = this.today();
    if (base === quote || targetDate > today || hasExactFxRate(this.value.book.fxRates, base, quote, targetDate)) return;
    const key = fxRateKey(base, quote, targetDate);
    if (this.fxInFlight.has(key) || (this.fxRetryAfter.get(key) ?? 0) > Date.now()) return;
    this.fxInFlight.add(key);
    try {
      const res = await fetchFxRateForDate(base, quote, targetDate, today);
      if (!this.alive || !res || res.effectiveDate !== targetDate) {
        this.fxRetryAfter.set(key, Date.now() + FX_BACKFILL_RETRY_MS);
        return;
      }
      await this.write((draft) => {
        if (hasExactFxRate(draft.book.fxRates, base, quote, targetDate)) return;
        const remaining = draft.book.fxRates.filter((rate) => rate.baseCurrency !== base ||
          rate.quoteCurrency !== quote || rate.effectiveDate !== targetDate);
        draft.book.fxRates = remaining.concat([{
          baseCurrency: base,
          quoteCurrency: quote,
          rateDecimalStr: res.rateDecimalStr,
          effectiveDate: targetDate,
          source: 'manual'
        }]);
      });
      this.fxRetryAfter.delete(key);
    } catch (_) {
      this.fxRetryAfter.set(key, Date.now() + FX_BACKFILL_RETRY_MS);
    } finally {
      this.fxInFlight.delete(key);
    }
  }

  private async refreshFxRates(): Promise<void> {
    if (STORE_OFFLINE || !this.alive || !this.ready) return;
    if (this.fxBackfillRunning) {
      this.fxBackfillRequested = true;
      return;
    }
    this.fxBackfillRunning = true;
    const quote = this.value.book.displayCurrency;
    const today = this.today();
    try {
      const now = Date.now();
      const projectedCurrencies = this.derivedTodayModel.projection.totals.map((total) => total.currency);
      const targets = missingFxTargets(this.value.book, today, projectedCurrencies)
        .map((target): FxBackfillEntry => {
          const key = fxRateKey(target.baseCurrency, target.quoteCurrency, target.targetDate);
          return { target: target, key: key, retryAfter: this.fxRetryAfter.get(key) ?? 0 };
        })
        .filter((entry) => !this.fxInFlight.has(entry.key) && entry.retryAfter <= now)
        .sort((first, second) => first.retryAfter - second.retryAfter)
        .slice(0, FX_BACKFILL_BATCH_SIZE);
      for (const entry of targets) {
        if (!this.alive || this.fxBackfillRequested || quote !== this.value.book.displayCurrency || today !== this.today()) break;
        const target = entry.target;
        await this.autoFetchFxForPair(target.baseCurrency, target.quoteCurrency, target.targetDate);
      }
    } finally {
      this.fxBackfillRunning = false;
      if (this.fxBackfillRequested) {
        this.fxBackfillRequested = false;
        this.refreshFxRates();
      }
    }
  }

  private async toggleNative(enabled: boolean): Promise<void> {
    const controller = this.controller;
    if (!this.context || !controller || !this.ready || this.reminderBusy || enabled === this.value.nativeReminders) return;
    hapticTap();
    this.reminderBusy = true;
    try {
      // Keep the user's choice even when they dismiss the system permission dialog.
      await this.write((draft) => { draft.nativeReminders = enabled; });
      if (enabled) {
        if (await requestCalendarAccess(this.context)) await askNotification(this.context);
        await controller.refresh(RELAY_SYNC_SKIP);
        this.showCalendarStatus(controller.getReminderSyncStatus());
      } else {
        const result = controller.getReminderSyncStatus();
        if (result.cleanupPending && result.permission === 'denied') {
          this.status('系统提醒已关闭，旧日程待清理。恢复日历权限后会自动清理', true);
        } else if (result.cleanupPending || result.failedCount > 0) {
          this.status('系统提醒已关闭，部分旧日程或代理提醒清理失败，将自动重试', true);
        } else {
          hapticSuccess();
          this.status(result.deletedCount > 0 ? `系统提醒已关闭，已清理 ${result.deletedCount} 条旧系统提醒` :
            '系统提醒已关闭，无待清理日程');
        }
      }
    } catch (_) {
      this.status('系统提醒设置失败，请重试', true);
    } finally {
      this.reminderBusy = false;
    }
  }

  private async recoverCalendarPermission(): Promise<void> {
    const controller = this.controller;
    if (!this.context || !controller || this.reminderBusy || this.reminderSync.permission !== 'denied') return;
    hapticTap();
    this.reminderBusy = true;
    try {
      await requestCalendarAccess(this.context);
      await controller.refresh(RELAY_SYNC_SKIP);
      const result = controller.getReminderSyncStatus();
      if (this.value.nativeReminders) this.showCalendarStatus(result);
      else if (!result.cleanupPending && result.failedCount === 0) this.status('旧系统日程清理已完成');
    } catch (_) {
      this.status('暂时无法检查日历权限', true);
    } finally {
      this.reminderBusy = false;
    }
  }

  private showCalendarStatus(result: NativeSyncStatus): void {
    if (result.permission === 'denied') {
      this.status('已开启自动同步，授予日历读写权限后生效', true);
    } else if (result.permission !== 'calendar') {
      this.status('系统日历暂不可用，稍后会自动重试', true);
    } else if (result.failedCount > 0 || result.cleanupPending) {
      this.status('部分系统日程待处理，稍后会自动重试', true);
    } else {
      hapticSuccess();
      this.status(`系统日历已同步：定时日程 ${result.calendarScheduled} 条 · 全天无定时 ${result.calendarAllDay} 条`);
    }
  }

  private async fireTestNotification(): Promise<void> {
    if (!this.context) return;
    hapticTap();
    const msg = await sendTestNotification(this.context);
    if (msg.includes('已发送')) hapticSuccess();
    this.status(msg, msg.includes('失败') || msg.includes('未开启'));
  }

  private async openNotifSettings(): Promise<void> {
    if (!this.context) return;
    hapticTap();
    const ok = await openSystemNotificationSettings(this.context);
    if (!ok) this.status(`无法打开系统通知设置，请在系统设置中手动查找 ${EDITION_NAME}`, true);
  }

  private addWidgetToDesktop(style: WidgetStyle, layout: WidgetLayout): void {
    if (!this.context) return;
    hapticTap();
    const ok = openWidgetManager(this.context.abilityInfo.bundleName, style, layout);
    if (!ok) {
      this.status(`可在桌面长按 ${EDITION_NAME} 图标 →「服务卡片」添加任意风格卡片`);
    } else {
      this.watchPlacedWidgets();
    }
  }

  private async exportFile(calendar: boolean): Promise<void> {
    if (!this.context) return;
    try {
      const book = this.value.book;
      const contents = calendar ? buildIcsCalendar({
        subscriptions: book.subscriptions, terms: book.terms, nowUtc: Date.now(), todayLocalDate: this.today()
      }) : serializeBackup(book, this.derivedLayouts);
      if (await saveDocument(this.context, EDITION_NAME + '-' + this.today() + (calendar ? '.ics' : '.json'), contents)) {
        hapticSuccess();
        this.status(calendar ? '日历文件已保存，可在日历中导入' : '已导出备份（不含任何密钥）');
      }
    } catch (_) {
      this.status('导出未完成，请检查文件位置后重试', true);
    }
  }

  private async chooseBackup(): Promise<void> {
    if (!this.context) return;
    try {
      const source = await pickBackup(this.context);
      if (source === null) return;
      const incoming = parseBackup(source);
      this.confirmRestore(incoming);
    } catch (_) {
      this.status('无法读取此备份。请检查文件格式与完整性。', true);
    }
  }

  private confirmRestore(incoming: BackupImport): void {
    this.getUIContext().showAlertDialog({
      title: '用备份替换本地账本？',
      message: '将恢复 ' + incoming.bundle.subscriptions.length + ' 条订阅及账本中的相关数据。' +
        (incoming.scrubbedRecords > 0 ? ' 已清理 ' + incoming.scrubbedRecords + ' 条记录中的疑似密钥。' : ''),
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: {
        value: '恢复',
        action: () => {
          this.write((draft) => {
            draft.book = incoming.bundle;
            draft.subscriptionIcons = [];
            draft.layouts = sanitizeLayouts(incoming.layouts);
            draft.claims = [];
            draft.widgetConfigs = reconcileRestoredWidgetConfigs(draft.widgetConfigs, draft.book.subscriptions);
          }).then(() => {
            this.status(`已恢复 ${incoming.bundle.subscriptions.length} 个订阅`);
            this.refreshFxRates();
          }).catch(() => this.status('无法保存，请核对输入与存储后重试', true));
        }
      }
    });
  }

  @Builder
  editorSheet() {
    if (this.sheetKind === 'template') {
      TemplatePickerSheet({
        palette: this.derivedPalette,
        springOverscroll: this.harmonyFlags().springOverscroll,
        onPick: (t: SubscriptionTemplate) => {
          hapticTap();
          const day = localDateInZone(this.asOf, t.billingZone);
          this.editDraft = makeDraft(null, null, t, day);
          this.sheetKind = 'subscription';
          this.sheetNonce += 1;
        },
        onClose: () => {
          this.sheetFromTemplate = false;
          this.sheetOpen = false;
        }
      })
    } else {
      SubscriptionEditor({
        palette: this.derivedPalette,
        today: this.today(),
        displayCurrency: this.value.book.displayCurrency,
        fxRates: STORE_OFFLINE ? this.value.book.fxRates : [],
        draft: this.editDraft,
        filesDir: this.context?.filesDir ?? '',
        discardIcon: (filename: string) => this.controller?.discardIcon(filename),
        canBackToTemplate: this.sheetFromTemplate && !this.editDraft.existing,
        fetchRateForDate: (base: string, quote: string, date: string) =>
          fetchFxRateForDate(base, quote, date, this.today()),
        onBackToTemplate: () => {
          this.sheetNonce += 1;
          this.sheetKind = 'template';
        },
        onSave: (edit: SubscriptionEdit, filename: string) => this.saveSubscription(edit, filename),
        onClose: () => {
          this.sheetFromTemplate = false;
          this.sheetOpen = false;
        }
      })
    }
  }

  onBackPress(): boolean {
    if (this.legalDocument !== '') {
      this.legalDocument = '';
      return true;
    }
    if (this.legalConsentRequired) {
      this.declineLegalConsent();
      return true;
    }
    if (this.usageGuide !== null) {
      this.closeUsageGuide();
      return true;
    }
    if (this.previewReminder !== null) {
      this.previewReminder = null;
      return true;
    }
    if (this.previewAnnouncement !== null) {
      this.previewAnnouncement = null;
      return true;
    }
    const queue = this.activePopupQueue();
    if (queue.length > 0) {
      this.ackPopupItem(queue[0]);
      return true;
    }
    if (!STORE_OFFLINE && this.popupSession === 'announcement') {
      const ann = pendingAnnouncement(this.value.seenAnnouncements ?? []);
      if (ann && ann.kind !== 'important') {
        this.markAllAnnouncementsSeen();
        return true;
      }
    }
    if (this.sheetOpen) {
      if (this.sheetKind === 'subscription' && this.sheetFromTemplate && !this.editDraft.existing) {
        this.sheetNonce += 1;
        this.sheetKind = 'template';
        return true;
      }
      this.sheetNonce += 1;
      this.sheetFromTemplate = false;
      this.sheetOpen = false;
      return true;
    }
    if (this.detailId) {
      this.detailId = '';
      return true;
    }
    if (this.committedPage === 'settings' && this.settingsPanel.length > 0) {
      this.settingsPanel = '';
      this.settingsScroller.scrollEdge(Edge.Top);
      return true;
    }
    if (this.committedPage !== 'today') {
      this.switchPage('today');
      return true;
    }
    return false;
  }

  @Builder
  mainTabs(usageEnabled: boolean) {
    Tabs({ barPosition: BarPosition.End, controller: this.tabsController,
      index: tabIndexOf(this.committedPage, usageEnabled) }) {
      TabContent() {
        Scroll(this.todayScroller) {
          Column() {
            Today({
              quotaLayout: this.derivedLayouts.today,
              palette: this.derivedPalette,
              season: this.derivedSeason,
              model: this.derivedTodayModel,
              iconFiles: this.value.subscriptionIcons ?? [],
              filesDir: this.context?.filesDir ?? '',
              usage: this.derivedUsageView,
              usageEnabled: usageEnabled,
              relayState: this.previewDemoUsage ? null : this.relayState,
              liveQuotas: this.liveQuotas,
              relayRefreshing: this.relayRefreshing,
              nameOf: (id: string) => this.findSubscription(id)?.name ?? '订阅',
              changeDecision: (id: string, state: DecisionState) => this.decision(id, state),
              openSubscription: (id: string) => this.showDetail(id),
              openLink: (url: string) => { this.openLink(url); },
              openSubs: () => this.switchPage('subs'),
              openUsage: () => this.switchPage('usage')
            })
          }
          .width('100%')
          .constraintSize({ maxWidth: Layout.fullWidthMax })
          .padding({
            top: this.topAvoidVp() + 20,
            bottom: this.bottomAvoidVp() + 96,
            left: Spacing.pageX + this.leftAvoidVp(),
            right: Spacing.pageX + this.rightAvoidVp()
          })
        }
        .align(Alignment.Top).width('100%').height('100%').scrollBar(BarState.Off)
        .backToTop(true)
        .edgeEffect(this.derivedHarmony.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
      }

      TabContent() {
        if (this.detailSubscription) {
          Scroll(this.subsScroller) {
            Column() {
              SubscriptionDetail({
                palette: this.derivedPalette,
                subscription: this.detailSubscription as Subscription,
                iconUri: customIconUri(this.context?.filesDir ?? '', subscriptionIconFile(this.value.subscriptionIcons, this.detailId)),
                terms: this.value.book.terms,
                today: this.derivedToday,
                displayZone: this.value.book.displayZone,
                reminders: this.detailReminders,
                back: () => { this.detailId = ''; },
                edit: () => this.edit(CUSTOM_TEMPLATE, this.findSubscription(this.detailId) ?? null),
                setStatus: (st: SubscriptionStatus) => this.updateSubStatus(this.detailId, st),
                remove: () => this.removeSubscription(this.detailId),
                link: (uri: string) => { this.openLink(uri); },
                decide: (id: string, next: DecisionState) => this.decision(id, next)
              })
            }
            .width('100%')
            .constraintSize({ maxWidth: Layout.fullWidthMax })
            .padding({
              top: this.topAvoidVp() + 20,
              bottom: this.bottomAvoidVp() + 96,
              left: Spacing.pageX + this.leftAvoidVp(),
              right: Spacing.pageX + this.rightAvoidVp()
            })
          }
          .align(Alignment.Top).width('100%').height('100%').scrollBar(BarState.Off)
          .backToTop(true)
          .edgeEffect(this.derivedHarmony.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
        } else {
          Subs({
            listLayout: this.derivedLayouts.subs,
            palette: this.derivedPalette,
            season: this.derivedSeason,
            subscriptions: this.value.book.subscriptions,
            iconFiles: this.value.subscriptionIcons ?? [],
            filesDir: this.context?.filesDir ?? '',
            terms: this.value.book.terms,
            fxRates: this.value.book.fxRates,
            displayCurrency: this.value.book.displayCurrency,
            today: this.derivedToday,
            pointLight: this.derivedHarmony.pointLight,
            springOverscroll: this.derivedHarmony.springOverscroll,
            topPad: this.topAvoidVp() + 20,
            bottomPad: this.bottomAvoidVp() + 96,
            leftPad: Spacing.pageX + this.leftAvoidVp(),
            rightPad: Spacing.pageX + this.rightAvoidVp(),
            listScroller: this.subsListScroller,
            open: (id: string) => this.showDetail(id),
            editSub: (sub: Subscription) => this.edit(CUSTOM_TEMPLATE, sub),
            removeSub: (id: string) => this.removeSubscription(id),
            openTemplatePicker: () => this.openTemplates()
          })
        }
      }

      if (usageEnabled) {
        TabContent() {
          Scroll(this.usageScroller) {
            Column() {
              if (this.previewDemoUsage) {
                NoticeBox({ message: '正在查看演示数据', palette: this.derivedPalette,
                  actionLabel: '返回同步数据', onAction: () => {
                    this.previewDemoUsage = false;
                    this.loadUsageWindow();
                  } })
              }
              Usage({
                palette: this.derivedPalette,
                season: this.derivedSeason,
                view: this.derivedUsageView,
                relayState: this.previewDemoUsage ? null : this.relayState,
                liveQuotas: this.liveQuotaViews,
                dismissQuota: (periodKey: string) => this.dismissQuota(periodKey),
                relayRefreshing: this.relayRefreshing,
                usageDays: this.usageDays,
                usageWindow: this.usageWindow,
                usageWindowLoading: this.usageWindowLoading,
                usageWindowError: this.usageWindowError,
                selectUsageWindow: (days: RelayUsageDays | null) => this.selectUsageWindow(days),
                syncRelay: () => { this.syncRelay(true, true); },
                quotaLayout: this.derivedLayouts.usage,
                quotaFiveHour: this.value.quotaFiveHour !== false,
                setQuotaFiveHour: (enabled: boolean) => this.act((draft) => { draft.quotaFiveHour = enabled; }),
                quotaWidgetPlaced: this.quotaWidgetPlaced(),
                refreshQuotas: () => {
                  hapticTap();
                  if (this.relayState && !this.previewDemoUsage) this.syncRelay(true, true);
                  else this.refreshNow(RELAY_SYNC_SKIP);
                },
                toQuotaWidget: () => this.toQuotaWidget(),
                scenario: this.value.usageScenario,
                subscriptions: this.derivedActiveSubs,
                displayZone: this.value.book.displayZone,
                endpoint: this.value.relayEndpoint,
                hasClaims: this.derivedHasClaims,
                settings: () => this.switchPage('settings', 'relay'),
                addKimiSubscription: () => { if (KIMI_CODE) this.edit(KIMI_CODE); },
                scenarioChanged: (id: UsageScenarioId) => this.act((draft) => draft.usageScenario = id),
                resetClaims: () => this.act((draft) => {
                  draft.claims = draft.claims.filter((c) => !!c.scenario && c.scenario !== draft.usageScenario);
                }, '已重置当前场景认领'),
                claim: (account: string, id: string) => this.act((draft) => {
                  if (!draft.book.subscriptions.some((sub) => sub.id === id && !sub.deletedAtUtc && sub.status === 'active')) {
                    throw new Error('仅可归属到活跃订阅');
                  }
                  const sc = draft.usageScenario;
                  draft.claims = draft.claims
                    .filter((claim) => !(claim.accountRef === account && (!claim.scenario || claim.scenario === sc)))
                    .concat([{ accountRef: account, subscriptionId: id, scenario: sc }]);
                }, '用量已归属')
              })
            }
            .width('100%')
            .constraintSize({ maxWidth: Layout.fullWidthMax })
            .padding({
              top: this.topAvoidVp() + 20,
              bottom: this.bottomAvoidVp() + 112,
              left: Spacing.pageX + this.leftAvoidVp(),
              right: Spacing.pageX + this.rightAvoidVp()
            })
          }
          .align(Alignment.Top).width('100%').height('100%').scrollBar(BarState.Off)
          .backToTop(true)
          .edgeEffect(this.derivedHarmony.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
        }
      }

      TabContent() {
        Scroll(this.settingsScroller) {
          Column() {
            Settings({
              layouts: this.derivedLayouts,
              setLayout: (value, surface) => this.act((draft) => {
                if (!surface) {
                  draft.layouts = { today: value, subs: value, usage: value, widgets: value };
                } else {
                  const layouts = sanitizeLayouts(draft.layouts, draft.quotaLayout);
                  if (surface === 'today') layouts.today = value;
                  else if (surface === 'subs') layouts.subs = value;
                  else if (surface === 'usage') layouts.usage = value;
                  else layouts.widgets = value;
                  draft.layouts = layouts;
                }
              }),
              setUsageEnabled: (enabled: boolean) => this.toggleUsage(enabled),
              openUsageGuide: () => { this.showUsageGuide('settings'); },
              palette: this.derivedPalette,
              value: this.value,
              snapshot: this.snapshot,
              today: this.derivedToday,
              reminderSync: this.reminderSync,
              reminderBusy: this.reminderBusy,
              widgetCount: this.widgetCount,
              panel: this.settingsPanel,
              season: this.derivedSeason,
              dateSeason: this.derivedDateSeason,
              seasonPreview: this.seasonPreview,
              onPanelChange: (p: SettingsPanel) => {
                this.settingsPanel = p;
                this.settingsScroller.scrollEdge(Edge.Top);
              },
              onSeasonPreviewChange: (s: Season | null) => {
                this.seasonPreview = s ?? '';
                this.updatePreviewSeason();
              },
              onPreviewReminder: (card: ReminderPopupCardModel) => {
                this.previewReminder = card;
              },
              onPreviewAnnouncement: (item: Announcement) => {
                this.previewAnnouncement = item;
              },
              settingsChange: (currency: string, zone: string) => this.setDisplay(currency, zone),
              changeFxRate: (previous: FxRate | null, next: FxRate | null) => this.write((draft) => {
                if (!STORE_OFFLINE) return;
                draft.book.fxRates = updateManualFxRate(draft.book.fxRates, previous, next);
              }),
              resetFxRates: () => this.write((draft) => {
                if (STORE_OFFLINE) resetManualFxRates(draft.book);
              }),
              setTheme: (mode: ThemeMode) => this.act((draft) => draft.theme = mode),
              setHaptics: (enabled: boolean) => this.setHaptics(enabled),
              setHarmonyFeatures: (patch: Partial<HarmonyFeatureFlags>) => this.setHarmonyFeatures(patch),
              placed: this.derivedPlaced,
              quotaSubIds: this.derivedQuotaSubIds,
              upcomingReminders: this.derivedUpcomingReminders,
              addWidget: (style: WidgetStyle, layout: WidgetLayout) => this.addWidgetToDesktop(style, layout),
              saveWidgetConfig: (formId: string, style: WidgetStyle, ids: string[] | null) =>
                this.saveWidgetConfig(formId, style, ids),
              previewSnapshot: (ids: string[] | null) => this.scopedSnapshot(ids),
              setQuotaRefresh: (minutes: number) => this.act((draft) => {
                draft.quotaAutoRefreshMin = normalizeQuotaRefreshMin(minutes);
              }),
              refreshSnapshot: () => {
                hapticTap();
                if (this.relayState) this.syncRelay(false);
                this.write(() => {}).then(() => {
                  this.refreshWidgetCount();
                  const res = this.controller?.getLastWidgetPush();
                  if (res && res.total > 0 && res.failed > 0) {
                    this.status(`快照已保存，但 ${res.failed}/${res.total} 张卡片推送失败`, true);
                  } else if (res && res.updated > 0) {
                    this.status(`快照已刷新并推送至 ${res.updated} 张桌面卡片`);
                  } else {
                    this.status('快照已刷新并缓存在本机');
                  }
                }).catch(() => this.status('快照刷新失败，请重试', true));
              },
              toggleReminder: (enabled: boolean) => { this.toggleNative(enabled); },
              recoverCalendar: () => { this.recoverCalendarPermission(); },
              testNotification: () => { this.fireTestNotification(); },
              openNotifSettings: () => { this.openNotifSettings(); },
              relayState: this.relayState,
              relayRefreshing: this.relayRefreshing,
              pairRelay: (origin: string, pairCode: string) =>
                this.controller?.pairRelay(origin, pairCode) ?? Promise.reject(new Error('账本尚未读取')),
              syncRelay: () => { this.syncRelay(); },
              disconnectRelay: () => {
                this.controller?.disconnectRelay().catch(() => this.status('Relay 断开失败，请重试', true));
              },
              backup: () => { this.exportFile(false); },
              calendar: () => { this.exportFile(true); },
              restore: () => { this.chooseBackup(); },
              clearAll: () => this.confirmClearAll(),
              openLegalDocument: (document: LegalDocumentId) => { this.legalDocument = document; }
            })
          }
          .width('100%')
          .constraintSize({ maxWidth: Layout.fullWidthMax })
          .padding({
            top: this.topAvoidVp() + 20,
            bottom: this.bottomAvoidVp() + 96,
            left: Spacing.pageX + this.leftAvoidVp(),
            right: Spacing.pageX + this.rightAvoidVp()
          })
        }
        .align(Alignment.Top).width('100%').height('100%').scrollBar(BarState.Off)
        .backToTop(true)
        .edgeEffect(this.derivedHarmony.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
      }
    }
    .width('100%')
    .height('100%')
    .linearGradientBlur(
      this.derivedHarmony.immersiveMaterial && this.topAvoidVp() > 0 && this.mainTabsHeight > 0 ? TOP_BLUR_BAND : 0,
      { fractionStops: topBlurStops(this.topAvoidVp(), this.mainTabsHeight), direction: GradientDirection.Bottom }
    )
    .onAreaChange((_old: Area, area: Area) => {
      const height = Number(area.height);
      if (Number.isFinite(height) && height > 0 && Math.abs(height - this.mainTabsHeight) >= 1) {
        this.mainTabsHeight = height;
      }
    })
    .barHeight(0)
    .scrollable(this.detailId.length === 0 && this.settingsPanel.length === 0)
    .animationDuration(260)
    .animationMode(AnimationMode.CONTENT_FIRST)
    .edgeEffect(this.derivedHarmony.springOverscroll ? EdgeEffect.Spring : EdgeEffect.None)
    .onAnimationStart((_index: number, targetIndex: number) => {
      if (usageEnabled !== this.showUsageTab) return;
      const key = tabKeyAt(targetIndex, usageEnabled);
      if (key !== undefined && this.indicatorPage !== key) this.indicatorPage = key;
    })
    .onChange((index: number) => {
      if (usageEnabled !== this.showUsageTab) return;
      const key = tabKeyAt(index, usageEnabled);
      if (key === undefined) return;
      if (this.indicatorPage !== key) this.indicatorPage = key;
      if (key === this.committedPage) return;
      if (this.committedPage === 'subs') this.closeSubsSwipes();
      this.committedPage = key;
      if (key !== 'subs') this.detailId = '';
      if (key !== 'settings') this.settingsPanel = '';
      else this.refreshWidgetCount();
      if (key === 'usage') this.showUsageGuide('usage');
    })
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      // Background canvas extends into top/bottom system safe areas; interactive UI stays cleanly inside safe area.
      Row()
        .width('100%')
        .height('100%')
        .backgroundColor(this.derivedPalette.bgCanvas)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])

      if (!this.legalConsentRequired && !this.ready) {
        Column({ space: Spacing.itemGap }) {
          Text(this.readFailure ? '无法读取本地账本' : '正在读取账本…')
            .attributeModifier(new TypographyModifier(body, this.derivedPalette.textPrimary))
          if (this.readFailure) {
            Text('原有数据已保留。').attributeModifier(new TypographyModifier(caption, this.derivedPalette.textSecondary))
            action('重试读取', this.derivedPalette, () => this.foreground(), true)
          }
        }.width('100%').height('100%').padding({ top: this.topAvoidVp() + 64 }).alignItems(HorizontalAlign.Center)
      } else if (this.ready) {
        // Recreate the native tab host when its pane count changes. The saved page
        // key selects the matching index when the new controller attaches.
        ForEach([this.showUsageTab], (usageEnabled: boolean) => {
          this.mainTabs(usageEnabled)
        }, (usageEnabled: boolean) => String(usageEnabled))
      }

      // The tab host blurs its own content. This overlay only tints the system status-bar region.
      if (this.derivedHarmony.immersiveScroll && this.topAvoidVp() > 0) {
        Row()
          .width('100%')
          .height(this.topAvoidVp() + TOP_BLUR_BAND)
          .position({ x: 0, y: 0 })
          .linearGradient({
            direction: GradientDirection.Bottom,
            colors: [
              [this.canvasTint(this.topTintAlpha(false)), 0],
              [this.canvasTint(this.topTintAlpha(true)), 0.62],
              [this.canvasTint('00'), 1]
            ]
          })
          .hitTestBehavior(HitTestMode.None)
      }

      if (this.ready) {
        Row()
          .width('100%')
          .height(this.bottomAvoidVp() + 88)
          .align(Alignment.Bottom)
          .linearGradient({
            direction: GradientDirection.Bottom,
            colors: [[this.canvasTint('00'), 0], [this.canvasTint('80'), 1]]
          })
          .hitTestBehavior(HitTestMode.None)
      }

      // Floating Toast Pill (hovering above FloatingTabBar)
      if (this.notice.length > 0) {
        Row() {
          Text(this.notice)
            .fontSize(caption.size).fontWeight(FontWeight.Medium)
            .fontColor(this.noticeError ? '#FFFFFF' : this.derivedPalette.accentOnPrimary)
            .padding({ left: 16, right: 16, top: 9, bottom: 9 })
            .backgroundColor(this.noticeError ? this.derivedPalette.statusDanger : this.derivedPalette.accentPrimary)
            .borderRadius(Radius.full)
            .shadow({ radius: 14, color: 'rgba(0, 0, 0, 0.22)', offsetX: 0, offsetY: 4 })
            .onClick(() => { this.notice = ''; })
        }
        .margin({ bottom: this.bottomAvoidVp() + 82 })
        .hitTestBehavior(HitTestMode.Transparent)
      }

      // HarmonyOS 7.0 Native Floating Frosted Capsule Tab Bar
      if (this.ready) {
        FloatingTabBar({
          currentTab: this.indicatorPage,
          usageEnabled: this.showUsageTab,
          pendingCount: this.derivedPendingCount,
          bottomInset: this.bottomAvoidVp(),
          immersiveMaterial: this.derivedHarmony.immersiveMaterial,
          pointLight: this.derivedHarmony.pointLight,
          palette: this.derivedPalette,
          onSelect: (key: TabKey) => this.switchPage(key)
        })
      }

      // In-App Reminder / Announcement Overlays (Claude 48a61f0 Popups + Template Previews)
      if (this.legalConsentRequired || this.legalDocument !== '') {
        LegalModal({
          palette: this.derivedPalette,
          document: this.legalDocument,
          firstLaunch: this.legalConsentRequired,
          error: this.legalError,
          exiting: this.legalExiting,
          onRead: (document: LegalDocumentId) => { this.legalDocument = document; },
          onAgree: () => this.acceptLegalConsent(),
          onDecline: () => { this.declineLegalConsent(); },
          onBack: () => { this.legalDocument = ''; }
        })
      } else if (this.usageGuide !== null) {
        UsageGuideOverlay({
          palette: this.derivedPalette,
          dismissLabel: this.usageGuide === 'toggle' ? '暂不开启' : '关闭',
          saving: this.usageGuideSaving,
          error: this.usageGuideError,
          onConfigure: () => { this.finishUsageGuide(true); },
          onDemo: () => { this.finishUsageGuide(false); },
          onClose: () => this.closeUsageGuide()
        })
      } else if (this.previewReminder !== null) {
        ReminderPopupOverlay({
          palette: this.derivedPalette,
          card: this.previewReminder,
          immersiveMaterial: this.derivedHarmony.immersiveMaterial,
          onPrimary: () => { this.previewReminder = null; },
          onSecondary: () => { this.previewReminder = null; },
          onSnooze: () => { this.previewReminder = null; },
          onClose: () => { this.previewReminder = null; }
        })
      } else if (this.previewAnnouncement !== null) {
        AnnouncementPopupOverlay({
          palette: this.derivedPalette,
          announcement: this.previewAnnouncement,
          today: this.derivedToday,
          immersiveMaterial: this.derivedHarmony.immersiveMaterial,
          onPrimary: () => {
            const target = this.previewAnnouncement?.primaryTab;
            const isTemplate = this.previewAnnouncement?.id === 'template-important';
            this.previewAnnouncement = null;
            if (!isTemplate && target !== undefined) this.switchPage(tabKeyAt(target, true) ?? 'today');
          },
          onSecondary: () => { this.previewAnnouncement = null; },
          onClose: () => { this.previewAnnouncement = null; }
        })
      } else if (this.ready && this.derivedPopupQueue.length > 0) {
        ReminderPopupOverlay({
          palette: this.derivedPalette,
          card: this.reminderCardFor(this.derivedPopupQueue[0], this.popupHandled + this.derivedPopupQueue.length),
          immersiveMaterial: this.derivedHarmony.immersiveMaterial,
          onPrimary: () => {
            const current = this.derivedPopupQueue[0];
            if (!current) return;
            this.ackPopupItem(current);
            if (current.kind === 'quota') {
              this.switchPage('usage');
            } else if (current.kind === 'cancel_by') {
              const url = current.sub.cancelActionUrl;
              const safeUrl = safeActionUrl(url);
              if (!STORE_OFFLINE && safeUrl && !isRestrictedDirectOpenUrl(safeUrl)) {
                this.openLink(safeUrl);
              } else {
                this.showDetail(current.sub.id);
              }
            }
          },
          onSecondary: () => {
            const current = this.derivedPopupQueue[0];
            if (!current) return;
            this.ackPopupItem(current);
            if (current.kind === 'cancel_by') {
              this.decision(current.sub.id, 'keep');
            } else if (current.kind === 'renewal') {
              this.showDetail(current.sub.id);
            }
          },
          onSnooze: () => {
            const current = this.derivedPopupQueue[0];
            if (current) this.snoozePopupItem(current);
          },
          onClose: () => {
            const current = this.derivedPopupQueue[0];
            if (current) this.ackPopupItem(current);
          }
        })
      } else if (!STORE_OFFLINE && this.ready && this.popupSession === 'announcement' &&
        pendingAnnouncement(this.value.seenAnnouncements ?? []) !== null) {
        AnnouncementPopupOverlay({
          palette: this.derivedPalette,
          announcement: pendingAnnouncement(this.value.seenAnnouncements ?? []) as Announcement,
          today: this.derivedToday,
          immersiveMaterial: this.derivedHarmony.immersiveMaterial,
          onPrimary: () => {
            const ann = pendingAnnouncement(this.value.seenAnnouncements ?? []);
            this.markAllAnnouncementsSeen();
            if (ann && ann.primaryTab !== undefined) this.switchPage(tabKeyAt(ann.primaryTab, true) ?? 'today');
          },
          onSecondary: () => { this.markAllAnnouncementsSeen(); },
          onClose: () => { this.markAllAnnouncementsSeen(); }
        })
      }
    }
    .width('100%')
    .height('100%')
    .bindSheet($$this.sheetOpen, this.editorSheet(), {
      height: SheetSize.LARGE,
      showClose: false,
      dragBar: true,
      backgroundColor: this.derivedPalette.bgElevated,
      onWillDismiss: (dismissAction: DismissSheetAction) => {
        if (dismissAction.reason === DismissReason.PRESS_BACK && this.sheetKind === 'subscription' &&
          this.sheetFromTemplate && !this.editDraft.existing) {
          this.sheetNonce += 1;
          this.sheetKind = 'template';
          return;
        }
        this.sheetNonce += 1;
        this.sheetFromTemplate = false;
        dismissAction.dismiss();
      }
    })
  }
}
