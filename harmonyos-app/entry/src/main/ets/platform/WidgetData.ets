import { normalizeQuotaLayout } from '../core/layouts';
import { STORE_OFFLINE } from '../core/edition';
import { formBindingData, formInfo, formProvider } from '@kit.FormKit';
import { Want } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { WidgetLayout, WidgetSnapshot, WidgetStyle } from '../core/types';
import { localDateInZone, zonedTimeToEpochMs } from '../core/timezone';
import { addDays } from '../core/localDate';
import { WidgetInstanceConfig, supportedWidgetStyle, widgetConfigFor } from '../core/widgetConfig';

export type ResolvedTheme = 'light' | 'dark';

/** A card the user has placed on the home screen. */
export interface PlacedWidget {
  formId: string;
  formName: string;
  layout: WidgetLayout;
  /** The design it was added with (a per-card setting may override it). */
  addedStyle: WidgetStyle;
}

/** Builds the snapshot over only some subscriptions, for cards that count only those. */
export type ScopedSnapshotBuilder = (ids: string[]) => WidgetSnapshot;
export type ScopedSnapshotWriter = (config: WidgetInstanceConfig, snapshot: WidgetSnapshot) => Promise<void>;

export interface WidgetPayload {
  widgetJson: string;
  dimension: number;
  widgetTheme: string;
  widgetStyle: string;
  quotaLayout: string;
  staleAt: number;
  serviceMessage: string;
}

export interface WidgetPushResult {
  total: number;
  updated: number;
  failed: number;
}

interface PreparedWidgetSnapshot {
  json: string;
  expires: number;
}

const LOG_DOMAIN = 0x0000;
const LOG_TAG = 'SubPulseWidget';

const KNOWN_FORMS: Set<string> = new Set([
  'widget', 'widget_countdown', 'widget_timeline', 'widget_ledger', 'widget_calendar', 'widget_quota'
]);

const lastPushedRevByForm: Map<string, number> = new Map();
let publishedFormsRequest: Promise<formInfo.RunningFormInfo[]> | null = null;

function publishedForms(): Promise<formInfo.RunningFormInfo[]> {
  if (publishedFormsRequest) return publishedFormsRequest;
  publishedFormsRequest = formProvider.getPublishedRunningFormInfos().finally(() => {
    publishedFormsRequest = null;
  });
  return publishedFormsRequest;
}

export function isKnownFormName(formName: string | undefined): boolean {
  return !!formName && KNOWN_FORMS.has(formName) && !(STORE_OFFLINE && formName === 'widget_quota');
}

export function shouldApplyFormRev(formId: string, snapshotRev: number, force: boolean = false): boolean {
  if (force) return true;
  const prev = lastPushedRevByForm.get(formId) ?? -1;
  return snapshotRev >= prev;
}

export function markFormRevApplied(formId: string, snapshotRev: number): void {
  const prev = lastPushedRevByForm.get(formId) ?? -1;
  lastPushedRevByForm.set(formId, Math.max(prev, snapshotRev));
}

/** Maps each registered form_config.json name to its own independent visual style. */
export function styleForFormName(formName: string | undefined, fallback: WidgetStyle = 'summary'): WidgetStyle {
  switch (formName) {
    case 'widget_countdown': return 'countdown';
    case 'widget_timeline': return 'timeline';
    case 'widget_ledger': return 'ledger';
    case 'widget_calendar': return 'calendar';
    case 'widget_quota': return supportedWidgetStyle('quota');
    case 'widget': return 'summary';
    default: return supportedWidgetStyle(fallback);
  }
}

/** Maps a lab preview style to its registered form_config.json card name. */
export function formNameForStyle(style: WidgetStyle): string {
  switch (supportedWidgetStyle(style)) {
    case 'countdown': return 'widget_countdown';
    case 'timeline': return 'widget_timeline';
    case 'ledger': return 'widget_ledger';
    case 'calendar': return 'widget_calendar';
    case 'quota': return 'widget_quota';
    default: return 'widget';
  }
}

export function layoutForDimension(dimension: number): WidgetLayout {
  if (dimension === formInfo.FormDimension.Dimension_1_2) return 'compact';
  if (dimension === formInfo.FormDimension.Dimension_2_4) return 'medium';
  return 'small';
}

/** The design a card shows: its own setting, else the one it was added with. */
export function styleForForm(configs: WidgetInstanceConfig[] | undefined, formId: string, formName: string | undefined): WidgetStyle {
  return supportedWidgetStyle(widgetConfigFor(configs, formId)?.style ?? styleForFormName(formName, 'summary'));
}

export function dimensionForLayout(layout: WidgetLayout): number {
  if (layout === 'compact') return formInfo.FormDimension.Dimension_1_2;
  if (layout === 'medium') return formInfo.FormDimension.Dimension_2_4;
  return formInfo.FormDimension.Dimension_2_2;
}

export function widgetExpiry(snapshot: WidgetSnapshot): number {
  const tomorrow = addDays(localDateInZone(snapshot.asOfUtc, snapshot.displayZone), 1);
  return Math.min(Date.parse(snapshot.asOfUtc) + 6 * 3600000, zonedTimeToEpochMs(tomorrow, 0, snapshot.displayZone));
}

export function widgetBinding(snapshot: WidgetSnapshot | null, theme: ResolvedTheme, style: WidgetStyle, dimension: number,
  message: string = ''): formBindingData.FormBindingData {
  return bindPreparedWidget(snapshot, prepareWidget(snapshot), theme, style, dimension, message);
}

function prepareWidget(snapshot: WidgetSnapshot | null): PreparedWidgetSnapshot {
  return snapshot ? { json: JSON.stringify(snapshot), expires: widgetExpiry(snapshot) } : { json: '', expires: 0 };
}

function bindPreparedWidget(snapshot: WidgetSnapshot | null, prepared: PreparedWidgetSnapshot, theme: ResolvedTheme,
  style: WidgetStyle, dimension: number, message: string = ''): formBindingData.FormBindingData {
  const expires = prepared.expires;
  const staleByTime = expires > 0 && Date.now() >= expires;
  const payload: WidgetPayload = {
    widgetJson: prepared.json,
    dimension: dimension,
    widgetTheme: theme,
    widgetStyle: supportedWidgetStyle(style),
    quotaLayout: normalizeQuotaLayout(snapshot?.quotaLayout),
    staleAt: expires,
    serviceMessage: message || (staleByTime || snapshot?.stale ? '快照已过期' : '')
  };
  return formBindingData.createFormBindingData(payload);
}

export async function scheduleExpiry(formId: string, snapshot: WidgetSnapshot): Promise<void> {
  await scheduleExpiryAt(formId, widgetExpiry(snapshot));
}

async function scheduleExpiryAt(formId: string, expires: number): Promise<void> {
  const left = expires - Date.now();
  const minutes = left > 0 ? Math.max(5, Math.ceil(left / 60000)) : 30;
  await formProvider.setFormNextRefreshTime(formId, minutes);
}

export async function pushWidgets(shared: WidgetSnapshot, theme: ResolvedTheme,
  configs: WidgetInstanceConfig[], scoped: ScopedSnapshotBuilder, cacheScoped: ScopedSnapshotWriter): Promise<WidgetPushResult> {
  const result: WidgetPushResult = { total: 0, updated: 0, failed: 0 };
  const built: Map<string, WidgetSnapshot> = new Map();
  const preparedSnapshots = new Map<WidgetSnapshot, PreparedWidgetSnapshot>();
  let forms: formInfo.RunningFormInfo[];
  try {
    forms = await publishedForms();
  } catch (err) {
    const error = err as BusinessError;
    // FormMgr can return 16500100 when there are no placed forms. If we have
    // saved cards, resolve each ID independently so one unavailable ID cannot
    // block the rest or cause an update with the wrong dimension.
    hilog.info(LOG_DOMAIN, LOG_TAG, 'list published forms unavailable code=%{public}d known=%{public}d err=%{public}s',
      error.code ?? 0, configs.length, error.message);
    forms = [];
    for (const config of configs) {
      try {
        forms.push(await formProvider.getPublishedRunningFormInfoById(config.formId));
      } catch (err) {
        result.total += 1;
        result.failed += 1;
        const error = err as BusinessError;
        hilog.error(LOG_DOMAIN, LOG_TAG, 'pushWidgets fail resolving formId=%{public}s code=%{public}d err=%{public}s',
          config.formId, error.code ?? 0, error.message);
      }
    }
  }
  for (const form of forms) {
    if (!isKnownFormName(form.formName)) continue;
    result.total += 1;
    try {
      const config = widgetConfigFor(configs, form.formId);
      const cardStyle = config?.style ?? styleForFormName(form.formName, 'summary');
      let snapshot = shared;
      if (config?.subscriptionIds) {
        // Keep scoped cards on their own snapshot to preserve subscription privacy.
        const key = JSON.stringify(config.subscriptionIds);
        snapshot = built.get(key) ?? scoped(config.subscriptionIds);
        built.set(key, snapshot);
        await cacheScoped(config, snapshot).catch(() => {
          hilog.warn(LOG_DOMAIN, LOG_TAG, 'writeScopedWidgetCache fail id=%{public}s', form.formId);
        });
      }
      const prepared = preparedSnapshots.get(snapshot) ?? prepareWidget(snapshot);
      preparedSnapshots.set(snapshot, prepared);
      await formProvider.updateForm(form.formId, bindPreparedWidget(snapshot, prepared, theme, cardStyle, form.dimension));
      markFormRevApplied(form.formId, snapshot.snapshotRev);
      await scheduleExpiryAt(form.formId, prepared.expires);
      result.updated += 1;
      hilog.info(LOG_DOMAIN, LOG_TAG, 'pushWidgets ok formId=%{public}s name=%{public}s dim=%{public}d rev=%{public}d',
        form.formId, form.formName, form.dimension, snapshot.snapshotRev);
    } catch (err) {
      result.failed += 1;
      const msg = err instanceof Error ? err.message : String(err);
      hilog.error(LOG_DOMAIN, LOG_TAG, 'pushWidgets fail formId=%{public}s name=%{public}s rev=%{public}d err=%{public}s',
        form.formId, form.formName, shared.snapshotRev, msg);
    }
  }
  return result;
}

/** The cards placed on the home screen, in the order the system reports them. */
export async function listPlacedWidgets(): Promise<PlacedWidget[]> {
  const forms = await publishedForms();
  return forms.filter((f) => isKnownFormName(f.formName)).map((f): PlacedWidget => ({
    formId: f.formId,
    formName: f.formName,
    layout: layoutForDimension(f.dimension),
    addedStyle: styleForFormName(f.formName, 'summary')
  }));
}

export function openWidgetManager(bundleName: string, style: WidgetStyle, layout: WidgetLayout): boolean {
  try {
    const want: Want = {
      bundleName: bundleName,
      abilityName: 'EntryFormAbility',
      parameters: {
        'ohos.extra.param.key.form_dimension': dimensionForLayout(layout),
        'ohos.extra.param.key.form_name': formNameForStyle(style),
        'ohos.extra.param.key.module_name': 'entry'
      }
    };
    formProvider.openFormManager(want);
    return true;
  } catch (_) {
    return false;
  }
}
