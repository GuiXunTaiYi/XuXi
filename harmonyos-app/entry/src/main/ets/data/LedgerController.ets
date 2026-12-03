import { sanitizeSubscriptionIcons } from '../core/customIcon';
import { cleanupOrphanIcons, deleteCustomIcon } from '../platform/CustomIconFiles';
import { buildMockQuotas } from '../core/mockUsage';
import { assessQuota, demoQuotaPeriodKey, isAllowedQuotaWindow } from '../core/quota';
import { sanitizeLayouts } from '../core/layouts';
import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { Ledger, LedgerStore, cleanupRelayTokenSync, clearRelayTokenSync, readRelayTokenSync, writeRelayTokenSync } from './Store';
import { isSnapshotStale, sameWidgetQuotas } from '../core/widget';
import { buildLedgerSnapshot } from '../core/widgetConfig';
import { STORE_OFFLINE } from '../core/edition';
import { rollForwardSubscription } from '../core/terms';
import { resolveUsageTabEnabled } from '../core/usageNavigation';
import { planReminders, reconcileReminders, sameReminderSchedules } from '../core/reminders';
import { validateBundle } from '../core/backup';
import { WidgetSnapshot } from '../core/types';
import {
  RelayConnectionState, RelayRefreshOutcome, RelaySyncIssue, isRelayCredential, normalizeRelayOrigin, relayConnectionQuotas,
  relayConnectionQuotaViews, relayQuotaDismissalPrefix, relayUtcMs
} from '../core/relayParse';
import { RelayClientError, relayHealth, relayMe, relayRedeem, relayTriggerRefresh, relayWeekly } from '../platform/RelayClient';
import { emptyNativeSyncStatus, NativeSyncStatus, syncNative } from '../platform/NativeReminders';
import { pushWidgets, WidgetPushResult } from '../platform/WidgetData';

export type LedgerAction = (draft: Ledger) => void;
export type LedgerListener = (value: Ledger, snapshot: WidgetSnapshot, reminders: NativeSyncStatus,
  relayState: RelayConnectionState | null) => void;

const RELAY_SYNC_INTERVAL_MS = 300_000;
/** Passed as the interval when this refresh must not start a Relay sync on its own. */
export const RELAY_SYNC_SKIP = -1;

export class LedgerController {
  private store: LedgerStore;
  private current: Ledger | undefined = undefined;
  private snapshot: WidgetSnapshot | undefined = undefined;
  private reminderSync: NativeSyncStatus = emptyNativeSyncStatus();
  private syncedOnce: boolean = false;
  private lastWidgetPush: WidgetPushResult = { total: 0, updated: 0, failed: 0 };
  private context: common.UIAbilityContext;
  private queue: Promise<void> = Promise.resolve();
  private listener: LedgerListener;
  private relay: RelayConnectionState | null = null;
  private relayGeneration: number = 0;
  private pairing: boolean = false;
  private disconnecting: boolean = false;
  private relayFlightId: string = '';
  private relayFlight: Promise<RelayRefreshOutcome | null> | null = null;
  private relayFlightTriggersDesktop: boolean = false;

  getRelayState(): RelayConnectionState | null {
    return this.relay;
  }

  discardIcon(filename: string): void {
    if (!this.current?.subscriptionIcons?.some((row) => row.filename === filename)) {
      deleteCustomIcon(this.context.filesDir, filename);
    }
  }

  getLastWidgetPush(): WidgetPushResult {
    return this.lastWidgetPush;
  }

  constructor(context: common.UIAbilityContext, listener: LedgerListener) {
    this.store = new LedgerStore(context);
    this.context = context;
    this.listener = listener;
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  /** `relayIntervalMs`: minimum time since the last Relay attempt before this refresh syncs again. */
  refresh(relayIntervalMs: number = RELAY_SYNC_INTERVAL_MS): Promise<void> {
    return this.enqueue(async () => {
      let loadedRelay: RelayConnectionState | null | undefined;
      if (!this.current) {
        const value = await this.store.load();
        cleanupOrphanIcons(this.context.filesDir, value.subscriptionIcons ?? []);
        if (!STORE_OFFLINE) {
          loadedRelay = await this.store.loadRelayState();
          let hasCredential = false;
          try {
            hasCredential = cleanupRelayTokenSync(this.context, loadedRelay) !== null;
          } catch (_) {
            // An inaccessible private store disables the connection without blocking the ledger.
          }
          if (loadedRelay && !hasCredential) {
            loadedRelay = this.copyRelayState(loadedRelay);
            loadedRelay.state = 'auth_required';
            loadedRelay.lastError = 'auth';
          }
          this.relay = loadedRelay;
        }
        this.current = value;
      }
      const current = this.current;
      const now = Date.now();
      const subscriptions = current.book.subscriptions.map((sub) => rollForwardSubscription(sub, current.book.terms, now));
      const reminders = reconcileReminders(current.reminders,
        planReminders(subscriptions, { nowUtc: now, displayZone: current.book.displayZone }), now);
      const quotaChanged = this.relay !== null &&
        !sameWidgetQuotas(relayConnectionQuotas(this.relay, now, current.dismissedQuotas), this.snapshot?.quotas ?? []);
      const changed = !this.snapshot || isSnapshotStale(this.snapshot, now) ||
        subscriptions.some((sub, index) => sub !== current.book.subscriptions[index]) ||
        !sameReminderSchedules(reminders, current.reminders) || quotaChanged;
      if (changed) {
        const draft = this.clone();
        // Keep the unset state until a user chooses or an existing Relay connection needs migration.
        if (loadedRelay && resolveUsageTabEnabled(draft.usageTabEnabled, true)) draft.usageTabEnabled = true;
        draft.book.subscriptions = subscriptions;
        draft.reminders = reminders;
        await this.commit(draft, now, loadedRelay);
      }
      if (changed || !this.syncedOnce || current.nativeReminders || this.reminderSync.cleanupPending) {
        await this.sync(now);
        this.syncedOnce = true;
      }
    }).then(() => {
      // Keep network I/O outside the ledger queue and away from reminder/UI refresh.
      this.syncRelayNow(false, relayIntervalMs).catch(() => {});
    });
  }

  async pairRelay(rawOrigin: string, pairCode: string): Promise<void> {
    if (STORE_OFFLINE) throw new Error('离线版不支持 Relay 配对');
    if (!this.current || this.relay || this.pairing || this.disconnecting) throw new Error('Relay 当前无法配对');
    const origin = normalizeRelayOrigin(rawOrigin);
    if (!origin) throw new Error('请输入 HTTPS Relay 地址或带端口的本机回环地址');
    if (!isRelayCredential(pairCode)) throw new Error('配对码格式无效');
    const connectionId = util.generateRandomUUID();
    const generation = ++this.relayGeneration;
    this.pairing = true;
    let redeemed = false;
    try {
      const health = await relayHealth(origin);
      if (!health.ok) throw new RelayClientError('schema');
      if (this.relayGeneration !== generation) return;
      const attempt = relayRedeem(origin, pairCode, connectionId);
      pairCode = '';
      const response = await attempt;
      if (this.relayGeneration !== generation) return;
      if (response.installation_id !== connectionId) throw new RelayClientError('schema');
      const state: RelayConnectionState = {
        connectionId: connectionId, origin: origin, principalId: response.principal_id,
        expiresAtUtc: response.expires_at_utc, scope: 'usage:read', state: 'verifying'
      };
      await this.enqueue(async () => {
        if (this.relayGeneration !== generation) return;
        const draft = this.clone();
        draft.relayEndpoint = origin;
        draft.usageTabEnabled = true;
        try {
          writeRelayTokenSync(this.context, connectionId, response.token);
          await this.commit(draft, Date.now(), state, generation);
          redeemed = true;
        } catch (_) {
          clearRelayTokenSync(this.context);
          throw new Error('Relay 连接保存失败');
        }
      });
    } catch (error) {
      if (this.relayGeneration !== generation) return;
      if (error instanceof RelayClientError) {
        if (error.category === 'auth') throw new Error('配对码无效、已过期，或未授予只读权限');
        if (error.category === 'redirect') throw new Error('Relay 地址返回重定向，请使用服务的直接地址');
        throw new Error('无法完成 Relay 配对，请检查地址和服务状态');
      }
      throw new Error('Relay 连接保存失败');
    } finally {
      pairCode = '';
      this.pairing = false;
    }
    if (redeemed && this.relayGeneration === generation) await this.syncRelayNow(true);
  }

  private isCurrentRelay(connectionId: string, generation: number): boolean {
    return this.relayGeneration === generation && this.relay?.connectionId === connectionId && !this.disconnecting;
  }

  async syncRelayNow(force: boolean = false, intervalMs: number = RELAY_SYNC_INTERVAL_MS,
    triggerDesktop: boolean = false): Promise<RelayRefreshOutcome | null> {
    if (STORE_OFFLINE || intervalMs < 0) return null;
    const state = this.relay;
    if (!state || state.state === 'auth_required' || this.disconnecting) return null;
    const previous = this.relayFlightId === state.connectionId ? this.relayFlight : null;
    if (previous && (!triggerDesktop || this.relayFlightTriggersDesktop)) return await previous;
    const now = Date.now();
    const lastAttempt = state.lastAttemptAtMs ?? state.lastSyncAtMs;
    if (!triggerDesktop && !force && lastAttempt !== undefined && now >= lastAttempt && now - lastAttempt < intervalMs) return null;
    const generation = this.relayGeneration;
    const flight = previous ? previous.catch(() => null).then(async (): Promise<RelayRefreshOutcome | null> => {
      const latest = this.relay;
      if (!latest || latest.state === 'auth_required' || !this.isCurrentRelay(state.connectionId, generation)) return null;
      return await this.performRelaySync(latest, Date.now(), triggerDesktop);
    }) : this.performRelaySync(state, now, triggerDesktop);
    this.relayFlightId = state.connectionId;
    this.relayFlight = flight;
    this.relayFlightTriggersDesktop = triggerDesktop;
    try {
      return await flight;
    } finally {
      if (this.relayFlight === flight) {
        this.relayFlightId = '';
        this.relayFlight = null;
        this.relayFlightTriggersDesktop = false;
      }
    }
  }

  private async performRelaySync(state: RelayConnectionState, now: number, triggerDesktop: boolean): Promise<RelayRefreshOutcome | null> {
    const connectionId = state.connectionId;
    const generation = this.relayGeneration;
    const attempted: RelayConnectionState = this.copyRelayState(state);
    attempted.lastAttemptAtMs = now;
    await this.enqueue(async () => {
      if (!this.isCurrentRelay(connectionId, generation)) return;
      await this.store.saveRelayAttempt(attempted);
      this.relay = attempted;
    });
    if (!this.isCurrentRelay(connectionId, generation)) return null;
    let result: RelayConnectionState = this.copyRelayState(attempted);
    let refreshResult: RelayRefreshOutcome | null = null;
    try {
      const credential = readRelayTokenSync(this.context);
      if (!credential || credential.connectionId !== connectionId) throw new RelayClientError('auth');
      if (state.state === 'verifying') {
        const me = await relayMe(state.origin, credential.token);
        if (!this.isCurrentRelay(connectionId, generation)) return null;
        if (me.principal_id !== state.principalId || me.installation_id !== connectionId) throw new RelayClientError('auth');
        result.expiresAtUtc = me.expires_at_utc ?? undefined;
      }
      if (triggerDesktop) {
        try {
          refreshResult = await relayTriggerRefresh(state.origin, credential.token);
        } catch (error) {
          if (error instanceof RelayClientError && error.category === 'auth') throw error;
          if (!(error instanceof RelayClientError && error.category === 'http' && error.httpStatus === 404)) {
            refreshResult = { status: 'trigger_error' };
          }
        }
        if (!this.isCurrentRelay(connectionId, generation)) return null;
      }
      const weekly = await relayWeekly(state.origin, credential.token);
      const receivedAt = relayUtcMs(weekly.server_time_utc) - (weekly.clockOffsetMs ?? 0);
      result = this.copyRelayState(result);
      result.state = 'paired';
      result.lastSyncAtMs = receivedAt;
      result.lastError = undefined;
      result.weeklyCache = weekly;
    } catch (error) {
      const issue: RelaySyncIssue = error instanceof RelayClientError ? error.category : 'network';
      result = this.copyRelayState(result);
      result.lastError = issue;
      result.state = issue === 'auth' ? 'auth_required' : result.state;
      if (issue === 'auth' && this.isCurrentRelay(connectionId, generation)) {
        clearRelayTokenSync(this.context);
        this.relay = result;
      }
    }
    await this.enqueue(async () => {
      if (!this.isCurrentRelay(connectionId, generation)) return;
      const finishedAt = Date.now();
      const current = this.current;
      const snapshot = this.snapshot;
      const quotas = relayConnectionQuotas(result, finishedAt, current?.dismissedQuotas);
      if (current && snapshot && !isSnapshotStale(snapshot, finishedAt) &&
        sameWidgetQuotas(quotas, snapshot.quotas ?? [])) {
        await this.store.saveRelayAttempt(result);
        this.relay = result;
        if (this.isCurrentRelay(connectionId, generation)) {
          this.listener(current, snapshot, this.reminderSync, result);
        }
      } else {
        await this.commit(this.clone(), finishedAt, result, generation);
      }
    });
    return this.isCurrentRelay(connectionId, generation) ? refreshResult : null;
  }

  async disconnectRelay(): Promise<void> {
    if (this.disconnecting) return;
    this.disconnecting = true;
    ++this.relayGeneration;
    try {
      await this.enqueue(async () => {
        // Invalidate the private credential before changing the public connection state.
        clearRelayTokenSync(this.context);
        const draft = this.clone();
        const connectionId = this.relay?.connectionId;
        if (connectionId) {
          const prefix = relayQuotaDismissalPrefix(connectionId);
          draft.dismissedQuotas = (draft.dismissedQuotas ?? []).filter((key) => !key.startsWith(prefix));
        }
        await this.commit(draft, Date.now(), null);
      });
    } finally {
      this.disconnecting = false;
    }
  }

  dismissQuota(periodKey: string, demo: boolean): Promise<void> {
    return this.enqueue(async () => {
      const draft = this.clone();
      const dismissed = draft.dismissedQuotas ?? [];
      if (dismissed.includes(periodKey)) return;
      const now = Date.now();
      const relay = this.relay;
      const ended = demo
        ? buildMockQuotas(draft.usageScenario, draft.book.subscriptions, now).some((reading) =>
          isAllowedQuotaWindow(reading.window) && demoQuotaPeriodKey(draft.usageScenario, reading) === periodKey &&
          assessQuota(reading, now).unknownReason === 'reset_since_reading')
        : relay !== null && relayConnectionQuotaViews(relay, now, dismissed).some((row) => row.periodKey === periodKey && row.ended);
      if (!ended) throw new Error('该额度周期尚未结束或已经更新');
      draft.dismissedQuotas = dismissed.concat([periodKey]);
      await this.commit(draft, now);
    });
  }

  mutate(action: LedgerAction): Promise<void> {
    return this.enqueue(async () => {
      const draft = this.clone();
      action(draft);
      if (this.current?.nativeReminders && !draft.nativeReminders) draft.reminderCleanupPending = true;
      validateBundle(draft.book);
      const now = Date.now();
      this.plan(draft, now);
      await this.commit(draft, now);
      await this.sync(now);
    });
  }

  getReminderSyncStatus(): NativeSyncStatus {
    return this.reminderSync;
  }

  private copyRelayState(state: RelayConnectionState): RelayConnectionState {
    return {
      connectionId: state.connectionId,
      origin: state.origin,
      principalId: state.principalId,
      scope: state.scope,
      expiresAtUtc: state.expiresAtUtc,
      state: state.state,
      lastSyncAtMs: state.lastSyncAtMs,
      lastAttemptAtMs: state.lastAttemptAtMs,
      lastError: state.lastError,
      weeklyCache: state.weeklyCache
    };
  }

  private clone(): Ledger {
    if (!this.current) throw new Error('账本尚未读取，请先重试');
    return JSON.parse(JSON.stringify(this.current)) as Ledger;
  }

  private plan(draft: Ledger, now: number): void {
    draft.book.subscriptions = draft.book.subscriptions.map((sub) => rollForwardSubscription(sub, draft.book.terms, now));
    draft.reminders = reconcileReminders(draft.reminders,
      planReminders(draft.book.subscriptions, { nowUtc: now, displayZone: draft.book.displayZone }), now);
  }

  private async commit(draft: Ledger, now: number, nextRelay?: RelayConnectionState | null, generation?: number): Promise<void> {
    const relay = nextRelay === undefined ? this.relay : nextRelay;
    const relayQuotas = relay ? relayConnectionQuotas(relay, now, draft.dismissedQuotas) : null;
    const previousRev = draft.widgetRevision;
    const layout = sanitizeLayouts(draft.layouts, draft.quotaLayout).widgets;
    const snapshot = buildLedgerSnapshot(draft.book, draft.usageScenario, now, previousRev, relayQuotas, null, layout, draft.dismissedQuotas);
    draft.widgetRevision = snapshot.snapshotRev;
    const previousIcons = this.current?.subscriptionIcons ?? [];
    draft.subscriptionIcons = sanitizeSubscriptionIcons(draft.subscriptionIcons, draft.book.subscriptions);
    await this.store.save(draft, snapshot, this.current?.widgetConfigs ?? [], nextRelay);
    this.current = draft;
    for (const row of previousIcons) this.discardIcon(row.filename);
    this.snapshot = snapshot;
    this.relay = relay;
    if (generation !== undefined && this.relayGeneration !== generation) return;
    this.listener(draft, snapshot, this.reminderSync, this.relay);
    const resolvedTheme: 'light' | 'dark' = draft.theme === 'system' ?
      (this.context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK ? 'dark' : 'light')
      : draft.theme;
    this.lastWidgetPush = await pushWidgets(snapshot, resolvedTheme, draft.widgetConfigs ?? [],
      (ids: string[]) => buildLedgerSnapshot(draft.book, draft.usageScenario, now, previousRev, relayQuotas, ids, layout, draft.dismissedQuotas),
      (config, scoped) => this.store.writeScopedWidgetCache(config, scoped, draft.theme));
  }

  private async sync(now: number): Promise<void> {
    const current = this.current;
    const snapshot = this.snapshot;
    if (!current || !snapshot) return;
    const outcome = await syncNative(this.context, current.reminders, current.book.subscriptions, current.nativeReminders,
      current.reminderCleanupPending === true || this.reminderSync.cleanupPending, current.book.displayZone, now);
    const next = outcome.status;
    const previous = this.reminderSync;
    const rowsChanged = !sameReminderSchedules(outcome.records, current.reminders);
    if (rowsChanged || next.cleanupPending !== (current.reminderCleanupPending === true)) {
      const draft = this.clone();
      draft.reminders = outcome.records;
      draft.reminderCleanupPending = next.cleanupPending;
      try {
        // System IDs and delivery status do not affect widget content or its revision.
        await this.store.save(draft, null, current.widgetConfigs ?? []);
        this.current = draft;
      } catch (_) {
        // The desired plan is already durable. Re-list system reminders on the next refresh.
        next.cleanupPending = true;
      }
    }
    this.reminderSync = next;
    if (this.current && (this.current !== current ||
      previous.permission !== next.permission || previous.cleanupPending !== next.cleanupPending ||
      previous.calendarScheduled !== next.calendarScheduled || previous.calendarAllDay !== next.calendarAllDay ||
      previous.agentScheduled !== next.agentScheduled || previous.failedCount !== next.failedCount)) {
      this.listener(this.current, snapshot, next, this.relay);
    }
  }
}
