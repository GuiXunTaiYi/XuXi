import { sanitizeLayouts } from '../core/layouts';
import { EDITION_NAME, STORE_OFFLINE } from '../core/edition';
import { hasAcceptedOfflinePrivacy } from '../core/legalConsent';
import { formBindingData, FormExtensionAbility, formInfo, formProvider } from '@kit.FormKit';
import { Configuration, ConfigurationConstant, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  Ledger, LedgerStore, RelayToken, SnapshotRow, clearRelayTokenSync, readLegalConsentSync, readRelayTokenSync,
  readWidgetCacheSync
} from '../data/Store';
import { RelayConnectionState, RelayWeekly, relayConnectionQuotas, relayUtcMs } from '../core/relayParse';
import { rollForwardSubscription } from '../core/terms';
import { WIDGET_MAX_QUOTAS, withStaleness } from '../core/widget';
import { buildLedgerSnapshot, firstWidgetSnapshot, widgetConfigFor, WidgetInstanceConfig } from '../core/widgetConfig';
import { WidgetQuota, WidgetSnapshot } from '../core/types';
import { RelayClientError, relayWeekly } from '../platform/RelayClient';
import {
  ResolvedTheme, isKnownFormName, markFormRevApplied, scheduleExpiry, shouldApplyFormRev, styleForFormName, widgetBinding
} from '../platform/WidgetData';

interface CardEventPayload {
  op?: string;
}

const LOG_DOMAIN = 0x0000;
const LOG_TAG = 'SubPulseWidget';

export default class EntryFormAbility extends FormExtensionAbility {
  private pending: Promise<void> = Promise.resolve();
  private removing: Map<string, Promise<void>> = new Map();

  private systemTheme(): ResolvedTheme {
    return this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK ? 'dark' : 'light';
  }

  private canAccessLedger(): boolean {
    return !STORE_OFFLINE || hasAcceptedOfflinePrivacy(readLegalConsentSync(this.context), STORE_OFFLINE);
  }

  onAddForm(want: Want): formBindingData.FormBindingData {
    const id = want.parameters?.[formInfo.FormParam.IDENTITY_KEY];
    const size = want.parameters?.[formInfo.FormParam.DIMENSION_KEY];
    const rawName = want.parameters?.[formInfo.FormParam.NAME_KEY];
    const formName = typeof rawName === 'string' && isKnownFormName(rawName) ? rawName : 'widget';
    const dimension = typeof size === 'number' ? size : formInfo.FormDimension.Dimension_2_2;
    const systemMode = this.systemTheme();
    if (!this.canAccessLedger()) {
      return widgetBinding(null, systemMode, styleForFormName(formName, 'summary'), dimension,
        `请先打开 ${EDITION_NAME} 查看协议`);
    }
    const frame = typeof id === 'string' ? new LedgerStore(this.context).readWidgetFrameSync(id) : null;
    const config = frame?.config ?? frame?.scoped?.config;
    const style = config?.style ?? styleForFormName(formName, 'summary');
    const theme = frame?.revision !== undefined ? frame.theme : frame?.scoped?.theme ?? 'system';
    const snapshot = firstWidgetSnapshot(config?.subscriptionIds ?? null, frame?.revision, frame?.scoped?.snapshot ?? null,
      () => readWidgetCacheSync(this.context)?.snapshot ?? null, Date.now());
    if (typeof id === 'string') this.enqueue(id, dimension, formName, true, false, snapshot !== null);
    return widgetBinding(snapshot, theme === 'system' ? systemMode : theme, style, dimension,
      snapshot ? '' : config?.subscriptionIds ? '等待刷新' : `打开 ${EDITION_NAME} 生成快照`);
  }

  onUpdateForm(formId: string): void {
    this.enqueue(formId, 0, '', false, false, true);
  }

  onRemoveForm(formId: string): void {
    if (!this.canAccessLedger()) return;
    const removal: Promise<void> = this.pending.then(async () => {
      const store = new LedgerStore(this.context);
      try {
        try {
          await store.removeWidgetConfig(formId);
        } catch (_) {
          await new Promise<void>((resolve) => { setTimeout(resolve, 250); });
          await store.removeWidgetConfig(formId);
        }
      } finally {
        await store.close().catch(() => {});
      }
    }).catch(() => {
      hilog.error(LOG_DOMAIN, LOG_TAG, 'removeWidgetConfig fail id=%{public}s', formId);
    }).finally(() => {
      if (this.removing.get(formId) === removal) this.removing.delete(formId);
    });
    this.removing.set(formId, removal);
    this.pending = removal;
  }

  onFormEvent(formId: string, message: string): void {
    let allow = true;
    if (message && message.trim().length > 0) {
      try {
        const parsed = JSON.parse(message) as CardEventPayload;
        allow = !parsed.op || parsed.op === 'refresh';
      } catch (_) {
        allow = false;
      }
    }
    if (!allow) return;
    this.enqueue(formId, 0, '', false, true, true);
  }

  onConfigurationUpdate(_config: Configuration): void {
    formProvider.getPublishedRunningFormInfos().then((forms) => {
      forms.forEach((form) => {
        if (isKnownFormName(form.formName)) {
          this.enqueue(form.formId, form.dimension, form.formName, false, false, true);
        }
      });
    }).catch(() => {});
  }

  onAcquireFormState(_want: Want): formInfo.FormState {
    return formInfo.FormState.READY;
  }

  private enqueue(id: string, dimension: number = 0, formName: string = '', adding: boolean = false,
    force: boolean = false, hasFirstFrame: boolean = false): void {
    if (!adding && this.removing.has(id)) return;
    this.pending = this.pending.then(async () => {
      if (this.removing.has(id) || !this.canAccessLedger()) return;
      const store = new LedgerStore(this.context);
      try {
        if (adding) await store.activateWidgetForm(id);
        if (this.removing.has(id)) return;
        await this.refresh(store, id, dimension, formName, adding, force, hasFirstFrame);
      } finally {
        await store.close().catch(() => {});
      }
    }).catch(() => {
      if (adding) hilog.error(LOG_DOMAIN, LOG_TAG, 'add form refresh fail id=%{public}s', id);
    });
  }

  private buildLiveSnapshotFromLedger(ledger: Ledger, now: number,
    relayQuotas: WidgetQuota[] | null, ids: string[] | null): WidgetSnapshot {
    const rolled = ledger.book.subscriptions.map((sub) => rollForwardSubscription(sub, ledger.book.terms, now));
    const book = ledger.book;
    return buildLedgerSnapshot({
      schemaVersion: book.schemaVersion, exportedAtUtc: book.exportedAtUtc, displayCurrency: book.displayCurrency,
      displayZone: book.displayZone, subscriptions: rolled, terms: book.terms, fxRates: book.fxRates, payments: book.payments
    }, ledger.usageScenario, now, ledger.widgetRevision - 1, relayQuotas, ids,
      sanitizeLayouts(ledger.layouts, ledger.quotaLayout).widgets, ledger.dismissedQuotas);
  }

  private async attemptRelayRefresh(relay: RelayConnectionState, credential: RelayToken,
    now: number): Promise<RelayConnectionState> {
    const updated: RelayConnectionState = {
      connectionId: relay.connectionId, origin: relay.origin, principalId: relay.principalId,
      scope: relay.scope, expiresAtUtc: relay.expiresAtUtc, state: relay.state,
      lastAttemptAtMs: now, lastSyncAtMs: relay.lastSyncAtMs, weeklyCache: relay.weeklyCache
    };
    try {
      const weekly: RelayWeekly = await relayWeekly(relay.origin, credential.token);
      updated.state = 'paired';
      updated.lastSyncAtMs = relayUtcMs(weekly.server_time_utc) - (weekly.clockOffsetMs ?? 0);
      updated.lastError = undefined;
      updated.weeklyCache = weekly;
    } catch (error) {
      updated.lastError = error instanceof RelayClientError ? error.category : 'network';
      if (updated.lastError === 'auth') updated.state = 'auth_required';
    }
    return updated;
  }

  private async refresh(store: LedgerStore, id: string, hint: number = 0, nameHint: string = '', adding: boolean = false,
    force: boolean = false, hasFirstFrame: boolean = false): Promise<void> {
    let dimension = hint;
    let formName = nameHint;
    if (!dimension || !formName) {
      try {
        const info = await formProvider.getPublishedRunningFormInfoById(id);
        if (!dimension) dimension = info.dimension;
        if (!formName) formName = info.formName;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        hilog.error(LOG_DOMAIN, LOG_TAG, 'refresh metadata fail id=%{public}s err=%{public}s', id, msg);
        return;
      }
    }
    if (!isKnownFormName(formName)) {
      return;
    }

    const systemMode = this.systemTheme();

    // The durable ledger carries this card's own design and subscription scope.
    let ledger: Ledger | null = null;
    try {
      ledger = await store.readLedgerReadOnly();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      hilog.error(LOG_DOMAIN, LOG_TAG, 'readLedgerReadOnly fail id=%{public}s err=%{public}s', id, msg);
    }
    if (!ledger) {
      await this.preserveScopedFrame(store, id, dimension, formName, hasFirstFrame);
      return;
    }
    const config: WidgetInstanceConfig | null = widgetConfigFor(ledger?.widgetConfigs, id);
    const style = config?.style ?? styleForFormName(formName, 'summary');
    const scope: string[] | null = config?.subscriptionIds ?? null;

    let snapshot: WidgetSnapshot | undefined;
    let resolvedTheme: ResolvedTheme = systemMode;
    let sourceLabel = 'none';

    let relay: RelayConnectionState | null | undefined;
    let relayAttemptApplied: boolean = false;
    try {
      relay = STORE_OFFLINE ? null : await store.loadRelayState();
      if (relay && relay.state === 'paired' && (force || style === 'quota')) {
        const credential: RelayToken | null = readRelayTokenSync(this.context);
        if (credential && credential.connectionId === relay.connectionId) {
          const updated: RelayConnectionState = await this.attemptRelayRefresh(relay, credential, Date.now());
          if (await store.saveRelayAttempt(updated, true)) {
            relay = updated;
            relayAttemptApplied = true;
            if (updated.state === 'auth_required' &&
              readRelayTokenSync(this.context)?.connectionId === updated.connectionId) {
              clearRelayTokenSync(this.context);
            }
          } else {
            relay = undefined;
            relay = await store.loadRelayState();
          }
        }
      }
    } catch (_) {
      relay = undefined;
      hilog.error(LOG_DOMAIN, LOG_TAG, 'Relay state unavailable during widget refresh');
    }

    const now: number = Date.now();
    // 1. Rebuild time-dependent snapshot from durable read-only SQLite ledger so counts/dates stay fresh while app is closed.
    if (relay !== undefined) {
      try {
        snapshot = this.buildLiveSnapshotFromLedger(ledger, now,
          relay ? relayConnectionQuotas(relay, now, ledger.dismissedQuotas) : null, scope);
        resolvedTheme = ledger.theme === 'system' ? systemMode : ledger.theme;
        sourceLabel = scope ? 'rdb_scoped' : 'rdb_live';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        hilog.error(LOG_DOMAIN, LOG_TAG, 'build snapshot fail id=%{public}s err=%{public}s', id, msg);
      }
    }

    // A card that counts only some subscriptions never falls back to the shared snapshot.
    if (!snapshot && scope) {
      await this.preserveScopedFrame(store, id, dimension, formName, hasFirstFrame, config);
      return;
    }

    // 2. Fallback to stored SQLite widget_snapshot if full ledger load failed or was null.
    if (!snapshot) {
      try {
        const row: SnapshotRow | null = await store.readSnapshot();
        if (row && row.snapshot) {
          snapshot = withStaleness(row.snapshot, now);
          resolvedTheme = row.theme === 'system' ? systemMode : row.theme;
          sourceLabel = 'rdb_snapshot';
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        hilog.error(LOG_DOMAIN, LOG_TAG, 'readSnapshot fail id=%{public}s err=%{public}s', id, msg);
      }
    }

    // 3. Fallback to Preferences cache if RDB is temporarily locked or empty.
    if (!snapshot) {
      const cached = readWidgetCacheSync(this.context);
      if (cached?.snapshot) {
        snapshot = withStaleness(cached.snapshot, now);
        resolvedTheme = cached.theme === 'system' ? systemMode : cached.theme;
        sourceLabel = 'prefs_cache';
      }
    }

    if (this.removing.has(id)) return;
    if (!snapshot) {
      // Never wipe out a valid rendered card on transient failure.
      if (!adding || hasFirstFrame) {
        hilog.info(LOG_DOMAIN, LOG_TAG, 'refresh preserved existing card id=%{public}s source=none', id);
        return;
      }
      try {
        await formProvider.updateForm(id, widgetBinding(null, systemMode, style, dimension, `打开 ${EDITION_NAME} 生成快照`));
      } catch (_) {}
      return;
    }

    if (relay && !scope) snapshot.quotas = relayConnectionQuotas(relay, now, ledger.dismissedQuotas).slice(0, WIDGET_MAX_QUOTAS);

    if (!shouldApplyFormRev(id, snapshot.snapshotRev, force || relayAttemptApplied)) {
      hilog.info(LOG_DOMAIN, LOG_TAG, 'refresh skipped older rev id=%{public}s rev=%{public}d', id, snapshot.snapshotRev);
      return;
    }

    const binding = widgetBinding(snapshot, resolvedTheme, style, dimension);
    try {
      if (config && scope) {
        await store.writeScopedWidgetCache(config, snapshot, ledger.theme).catch(() => {});
        if (this.removing.has(id)) return;
      }
      if (!store.isWidgetLedgerCurrent()) {
        await formProvider.setFormNextRefreshTime(id, 5).catch(() => {});
        return;
      }
      await formProvider.updateForm(id, binding);
      markFormRevApplied(id, snapshot.snapshotRev);
      hilog.info(LOG_DOMAIN, LOG_TAG, 'refresh ok id=%{public}s name=%{public}s dim=%{public}d src=%{public}s rev=%{public}d stale=%{public}s',
        id, formName, dimension, sourceLabel, snapshot.snapshotRev, String(snapshot.stale));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      hilog.error(LOG_DOMAIN, LOG_TAG, 'updateForm fail id=%{public}s rev=%{public}d err=%{public}s', id, snapshot.snapshotRev, msg);
      return;
    }

    try {
      if (adding) await formProvider.setFormNextRefreshTime(id, 5);
      else await scheduleExpiry(id, snapshot);
    } catch (_) {}
  }

  private async preserveScopedFrame(store: LedgerStore, id: string, dimension: number, formName: string,
    hasFirstFrame: boolean, knownConfig: WidgetInstanceConfig | null = null): Promise<void> {
    if (this.removing.has(id)) return;
    const frame = store.readWidgetFrameSync(id);
    const config = frame.revision !== undefined ? frame.config : frame.scoped?.config ?? knownConfig;
    if (config?.subscriptionIds) {
      const snapshot = frame.scoped?.snapshot ?? null;
      if (snapshot !== null || !hasFirstFrame) {
        if (snapshot) snapshot.stale = true;
        const theme = frame.revision !== undefined ? frame.theme : frame.scoped?.theme ?? 'system';
        await formProvider.updateForm(id, widgetBinding(snapshot, theme === 'system' ? this.systemTheme() : theme,
          config.style, dimension, snapshot ? '快照已过期' : '等待刷新')).catch(() => {});
      }
    } else if (!hasFirstFrame && frame.revision !== undefined) {
      const shared = readWidgetCacheSync(this.context)?.snapshot ?? null;
      const style = config?.style ?? styleForFormName(formName, 'summary');
      const theme = frame.theme === 'system' ? this.systemTheme() : frame.theme;
      if (shared) shared.stale = true;
      await formProvider.updateForm(id, widgetBinding(shared, theme, style, dimension, '快照已过期')).catch(() => {});
    }
    if (!this.removing.has(id)) await formProvider.setFormNextRefreshTime(id, 5).catch(() => {});
  }
}
