import { SubscriptionIconRef, sanitizeSubscriptionIcons } from '../core/customIcon';
import { Layouts, QuotaLayout, sanitizeLayouts } from '../core/layouts';
import { Context } from '@kit.AbilityKit';
import { preferences, relationalStore } from '@kit.ArkData';
import {
  BackupBundle, HarmonyFeatureFlags, ReminderSchedule, WidgetLayout, WidgetSnapshot, WidgetStyle,
  defaultHarmonyFeatures, normalizeHarmonyFeatures
} from '../core/types';
import { validateBundle } from '../core/backup';
import { PopupState, emptyPopupState } from '../core/popups';
import { ThemeMode } from '../theme/Tokens';
import { UsageScenarioId } from '../core/mockUsage';
import { RelayConnectionState, isRelayCredential, normalizeRelayOrigin, parseRelayWeekly, relayUtcMs } from '../core/relayParse';
import {
  WidgetInstanceConfig, normalizeQuotaRefreshMin, sanitizeWidgetConfigs, widgetConfigFor
} from '../core/widgetConfig';

export type { WidgetLayout, WidgetStyle };

const WIDGET_CACHE_PREFS = 'subpulse_widget_cache';
const WIDGET_CACHE_KEY = 'snapshot_row_v1';
const RELAY_PRIVATE_PREFS = 'subpulse_relay_private';
const RELAY_BEARER_KEY = 'bearer_v1';
const LEGAL_CONSENT_PREFS = 'xuxi_legal_consent';
const LEGAL_CONSENT_KEY = 'accepted_policy_version_v1';

export function readLegalConsentSync(context: Context): string {
  try {
    // The card extension runs in a separate process and needs the committed version.
    preferences.removePreferencesFromCacheSync(context, { name: LEGAL_CONSENT_PREFS });
    const pref = preferences.getPreferencesSync(context, { name: LEGAL_CONSENT_PREFS });
    const version = pref.getSync(LEGAL_CONSENT_KEY, '');
    return typeof version === 'string' ? version : '';
  } catch (_) {
    return '';
  }
}

export function writeLegalConsentSync(context: Context, version: string): void {
  const pref = preferences.getPreferencesSync(context, { name: LEGAL_CONSENT_PREFS });
  pref.putSync(LEGAL_CONSENT_KEY, version);
  pref.flushSync();
}

export interface RelayToken {
  connectionId: string;
  token: string;
}

export function readRelayTokenSync(context: Context): RelayToken | null {
  try {
    preferences.removePreferencesFromCacheSync(context, { name: RELAY_PRIVATE_PREFS });
    const pref = preferences.getPreferencesSync(context, { name: RELAY_PRIVATE_PREFS });
    const raw = pref.getSync(RELAY_BEARER_KEY, '');
    if (typeof raw !== 'string' || raw.length === 0) return null;
    const value = JSON.parse(raw) as RelayToken;
    return value && typeof value.connectionId === 'string' && isRelayCredential(value.token) ? value : null;
  } catch (_) {
    return null;
  }
}

export function writeRelayTokenSync(context: Context, connectionId: string, token: string): void {
  if (!isRelayCredential(token)) throw new Error('Relay 凭据格式无效');
  try {
    const pref = preferences.getPreferencesSync(context, { name: RELAY_PRIVATE_PREFS });
    const record: RelayToken = { connectionId: connectionId, token: token };
    pref.putSync(RELAY_BEARER_KEY, JSON.stringify(record));
    pref.flushSync();
  } catch (_) {
    throw new Error('Relay 凭据保存失败');
  }
}

export function clearRelayTokenSync(context: Context): void {
  try {
    const pref = preferences.getPreferencesSync(context, { name: RELAY_PRIVATE_PREFS });
    pref.deleteSync(RELAY_BEARER_KEY);
    pref.flushSync();
  } catch (_) {
    throw new Error('Relay 凭据移除失败');
  }
}

export function cleanupRelayTokenSync(context: Context, state: RelayConnectionState | null): RelayToken | null {
  const token = readRelayTokenSync(context);
  if (state && state.state !== 'auth_required' && token && token.connectionId === state.connectionId) return token;
  clearRelayTokenSync(context);
  return null;
}

async function writeWidgetCache(context: Context, body: string): Promise<void> {
  try {
    const pref = await preferences.getPreferences(context, { name: WIDGET_CACHE_PREFS });
    await pref.put(WIDGET_CACHE_KEY, body);
    await pref.flush();
  } catch (_) {
    // Non-fatal; SQLite remains the durable source of truth.
  }
}

export function readWidgetCacheSync(context: Context): SnapshotRow | null {
  try {
    // Evict in-memory Preferences cache so the :form process always observes main-app commits.
    preferences.removePreferencesFromCacheSync(context, { name: WIDGET_CACHE_PREFS });
    const pref = preferences.getPreferencesSync(context, { name: WIDGET_CACHE_PREFS });
    const raw = pref.getSync(WIDGET_CACHE_KEY, '') as string;
    if (!raw || typeof raw !== 'string') return null;
    const parsed = JSON.parse(raw) as SnapshotRow;
    if (!parsed || !parsed.snapshot || typeof parsed.snapshot.asOfUtc !== 'string') return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

export interface UsageClaim {
  accountRef: string;
  subscriptionId: string;
  scenario?: UsageScenarioId;
}

export interface Ledger {
  version: number;
  book: BackupBundle;
  theme: ThemeMode;
  widgetLayout: WidgetLayout;
  widgetStyle: WidgetStyle;
  usageScenario: UsageScenarioId;
  usageTabEnabled?: boolean;
  usageGuideSeen?: boolean;
  claims: UsageClaim[];
  /** Device-local dismissed quota periods. */
  dismissedQuotas?: string[];
  /** Device-local files, excluded from book and v1 backup. */
  subscriptionIcons?: SubscriptionIconRef[];
  relayEndpoint: string;
  nativeReminders: boolean;
  reminderCleanupPending?: boolean;
  reminders: ReminderSchedule[];
  widgetRevision: number;
  seenAnnouncements?: string[];
  popupState?: PopupState;
  hapticsEnabled?: boolean;
  harmonyFeatures?: HarmonyFeatureFlags;
  /** Per-card design and subscription scope for the real home-screen cards (device pref, never in a backup). */
  widgetConfigs?: WidgetInstanceConfig[];
  /** Plan limits on the usage tab: one bar per plan, or a grid of ring cards. */
  layouts?: Layouts;
  quotaLayout?: QuotaLayout;
  quotaFiveHour?: boolean;
  /** Minutes between automatic quota refreshes while the app is open; 0 = only on open / return. */
  quotaAutoRefreshMin?: number;
}

export interface SnapshotRow {
  snapshot: WidgetSnapshot;
  theme: ThemeMode;
  style: WidgetStyle;
}

interface ScopedWidgetRow {
  config: WidgetInstanceConfig;
  snapshot: WidgetSnapshot;
  theme: ThemeMode;
}

interface WidgetFrame {
  config: WidgetInstanceConfig | null;
  revision: number | undefined;
  theme: ThemeMode;
  scoped: ScopedWidgetRow | null;
}

const CONFIG: relationalStore.StoreConfig = {
  name: 'subpulse.db', securityLevel: relationalStore.SecurityLevel.S2, allowRebuild: false
};
const WIDGET_CONFIG: relationalStore.StoreConfig = {
  name: 'subpulse.db', securityLevel: relationalStore.SecurityLevel.S2, allowRebuild: false, isReadOnly: true
};
const CREATE = 'CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY, body TEXT NOT NULL, widget_snapshot TEXT NOT NULL)';
const CREATE_RELAY = 'CREATE TABLE IF NOT EXISTS relay_state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)';
const CREATE_WIDGET_CACHE = 'CREATE TABLE IF NOT EXISTS widget_form_cache (form_id TEXT PRIMARY KEY, body TEXT NOT NULL)';
const CREATE_REMOVED_WIDGETS = 'CREATE TABLE IF NOT EXISTS widget_removed_forms (form_id TEXT PRIMARY KEY)';
const READ_LEDGER = 'SELECT body FROM ledger WHERE id=1';
const READ_REMOVED_WIDGET = 'SELECT 1 FROM widget_removed_forms WHERE form_id=?';
const MARK_WIDGET_REMOVED = 'INSERT OR IGNORE INTO widget_removed_forms (form_id) VALUES (?)';
const CLEAR_WIDGET_REMOVED = 'DELETE FROM widget_removed_forms WHERE form_id=?';
const DELETE_SCOPED_WIDGET = 'DELETE FROM widget_form_cache WHERE form_id=?';
const WRITE_SCOPED_WIDGET = 'INSERT OR REPLACE INTO widget_form_cache (form_id, body) ' +
  'SELECT ?, ? FROM ledger WHERE id=1 AND body=?';
const WRITE_LEDGER = 'INSERT OR REPLACE INTO ledger (id, body, widget_snapshot) VALUES (1, ?, ?)';
const UPDATE_LEDGER_BODY = 'UPDATE ledger SET body=? WHERE id=1';
const WRITE_RELAY = 'INSERT OR REPLACE INTO relay_state (id, body) VALUES (1, ?)';
const DELETE_RELAY = 'DELETE FROM relay_state WHERE id=1';

function relayStateJson(state: RelayConnectionState): string {
  const weekly = state.weeklyCache;
  const serialized: RelayConnectionState = {
    connectionId: state.connectionId,
    origin: state.origin,
    principalId: state.principalId,
    scope: state.scope,
    expiresAtUtc: state.expiresAtUtc,
    state: state.state,
    lastSyncAtMs: state.lastSyncAtMs,
    lastAttemptAtMs: state.lastAttemptAtMs,
    lastError: state.lastError,
    weeklyCache: weekly ? {
      from: weekly.from,
      to: weekly.to,
      days: weekly.days,
      as_of_utc: weekly.as_of_utc,
      server_time_utc: weekly.server_time_utc,
      totals: weekly.totals,
      possible_duplicate: weekly.possible_duplicate,
      by_provider_model: weekly.by_provider_model,
      sources: weekly.sources,
      weekly_quota_snapshots: weekly.weekly_quota_snapshots
    } : undefined
  };
  return JSON.stringify(serialized);
}

export function freshLedger(): Ledger {
  return {
    version: 1,
    book: { schemaVersion: 1, exportedAtUtc: new Date().toISOString(), displayCurrency: 'CNY',
      displayZone: 'Asia/Shanghai', subscriptions: [], terms: [], fxRates: [], payments: [] },
    theme: 'system', widgetLayout: 'small', widgetStyle: 'summary', usageScenario: 'normal', claims: [], relayEndpoint: '',
    nativeReminders: false, reminders: [], widgetRevision: 0, seenAnnouncements: [], popupState: emptyPopupState(),
    hapticsEnabled: false, usageGuideSeen: false,
    harmonyFeatures: defaultHarmonyFeatures(),
    widgetConfigs: [],
    layouts: sanitizeLayouts(),
    quotaAutoRefreshMin: normalizeQuotaRefreshMin(undefined)
  };
}

export class LedgerStore {
  private database: relationalStore.RdbStore | undefined = undefined;
  private loadedRelayStateBody: string | undefined = undefined;
  private loadedWidgetLedgerBody: string | undefined = undefined;
  private context: Context;

  constructor(context: Context) {
    this.context = context;
  }

  async close(): Promise<void> {
    const db: relationalStore.RdbStore | undefined = this.database;
    this.database = undefined;
    this.loadedRelayStateBody = undefined;
    this.loadedWidgetLedgerBody = undefined;
    await db?.close();
  }

  private async open(): Promise<relationalStore.RdbStore> {
    if (this.database) return this.database;
    const db = await relationalStore.getRdbStore(this.context, CONFIG);
    try {
      await db.executeSql(CREATE);
      await db.executeSql(CREATE_WIDGET_CACHE);
      await db.executeSql(CREATE_REMOVED_WIDGETS);
      await db.executeSql(CREATE_RELAY).catch(() => { throw new Error('Relay 存储初始化失败'); });
    } catch (error) {
      await db.close().catch(() => {});
      if (error instanceof Error) throw error;
      throw new Error('账本存储初始化失败');
    }
    this.database = db;
    return db;
  }

  private parseLedgerJson(raw: string): Ledger {
    const value = JSON.parse(raw) as Ledger;
    if (!value || value.version !== 1 || !Array.isArray(value.reminders) || !Array.isArray(value.claims) ||
      !Number.isSafeInteger(value.widgetRevision) || value.widgetRevision < 0 ||
      (value.theme !== 'light' && value.theme !== 'dark' && value.theme !== 'system') ||
      !['compact', 'small', 'medium'].includes(value.widgetLayout) ||
      !['summary', 'countdown', 'timeline', 'ledger', 'calendar', 'quota'].includes(value.widgetStyle) ||
      !['normal', 'stalled', 'unassigned', 'unpriced'].includes(value.usageScenario) ||
      typeof value.nativeReminders !== 'boolean' || typeof value.relayEndpoint !== 'string' ||
      (value.hapticsEnabled !== undefined && typeof value.hapticsEnabled !== 'boolean') ||
      value.reminders.some((row) => !row || typeof row.id !== 'string' ||
        typeof row.fireAtUtc !== 'string' || !Number.isFinite(Date.parse(row.fireAtUtc))) ||
      value.claims.some((claim) => !claim || typeof claim.accountRef !== 'string' ||
        typeof claim.subscriptionId !== 'string' ||
        (claim.scenario !== undefined && !['normal', 'stalled', 'unassigned', 'unpriced'].includes(claim.scenario)))) {
      throw new Error('账本版本或内容无效');
    }
    validateBundle(value.book);
    // Reminder records live in ledger.body (JSON), so older SQLite rows need no table rewrite.
    for (const row of value.reminders) {
      if (row.presentation !== 'same_day_timed' && row.presentation !== 'same_day_all_day') {
        row.presentation = 'timed';
      }
      if (typeof row.timeRuleKey !== 'string') row.timeRuleKey = undefined;
    }
    value.reminderCleanupPending = value.reminderCleanupPending === true ||
      (!value.nativeReminders && value.reminders.some((row) =>
        !!row.systemId && (row.backend === 'calendar_fallback' || row.backend === 'native_reminder')));
    value.harmonyFeatures = normalizeHarmonyFeatures(value.harmonyFeatures);
    if (typeof value.usageTabEnabled !== 'boolean') value.usageTabEnabled = undefined;
    value.usageGuideSeen = value.usageGuideSeen === true;
    value.dismissedQuotas = Array.isArray(value.dismissedQuotas)
      ? Array.from(new Set(value.dismissedQuotas.filter((key) => typeof key === 'string' && key.length <= 550))) : [];
    value.subscriptionIcons = sanitizeSubscriptionIcons(value.subscriptionIcons, value.book.subscriptions);
    value.widgetConfigs = sanitizeWidgetConfigs(value.widgetConfigs);
    value.layouts = sanitizeLayouts(value.layouts, value.quotaLayout);
    value.quotaLayout = undefined;
    value.quotaAutoRefreshMin = normalizeQuotaRefreshMin(value.quotaAutoRefreshMin);
    return value;
  }

  async load(): Promise<Ledger> {
    const db = await this.open();
    const set = await db.querySql('SELECT body FROM ledger WHERE id=1');
    try {
      if (!set.goToFirstRow()) {
        if (set.rowCount !== 0) throw new Error('账本读取失败');
        return freshLedger();
      }
      return this.parseLedgerJson(set.getString(0));
    } finally {
      set.close();
    }
  }

  async loadRelayState(): Promise<RelayConnectionState | null> {
    this.loadedRelayStateBody = undefined;
    const db = await this.open();
    let set: relationalStore.ResultSet | undefined;
    try {
      set = await db.querySql('SELECT body FROM relay_state WHERE id=1');
      if (!set.goToFirstRow()) {
        if (set.rowCount !== 0) throw new Error('Relay 连接读取失败');
        return null;
      }
      const raw = set.getString(0);
      try {
        const state = JSON.parse(raw) as RelayConnectionState;
        if (!state || typeof state.connectionId !== 'string' || !state.connectionId ||
          typeof state.principalId !== 'string' || !state.principalId ||
          typeof state.origin !== 'string' || normalizeRelayOrigin(state.origin) !== state.origin ||
          state.scope !== 'usage:read' || !['paired', 'verifying', 'auth_required'].includes(state.state)) return null;
        const lastSync = state.lastSyncAtMs;
        const lastAttempt = state.lastAttemptAtMs;
        const expires = state.expiresAtUtc;
        const result: RelayConnectionState = {
          connectionId: state.connectionId, origin: state.origin, principalId: state.principalId,
          scope: state.scope, state: state.state,
          expiresAtUtc: typeof expires === 'string' && Number.isFinite(relayUtcMs(expires)) ? expires : undefined,
          lastSyncAtMs: lastSync !== undefined && Number.isSafeInteger(lastSync) && lastSync >= 0 &&
            lastSync <= 8.64e15 ? lastSync : undefined,
          lastAttemptAtMs: lastAttempt !== undefined && Number.isSafeInteger(lastAttempt) && lastAttempt >= 0 &&
            lastAttempt <= 8.64e15 ? lastAttempt : undefined
        };
        if (state.lastError && ['auth', 'network', 'http', 'redirect', 'schema'].includes(state.lastError)) result.lastError = state.lastError;
        if (state.weeklyCache && result.lastSyncAtMs !== undefined) {
          result.weeklyCache = parseRelayWeekly(JSON.stringify(state.weeklyCache), result.lastSyncAtMs) ?? undefined;
        }
        this.loadedRelayStateBody = raw;
        return result;
      } catch (_) {
        return null;
      }
    } catch (_) {
      throw new Error('Relay 连接读取失败');
    } finally {
      try {
        set?.close();
      } catch (_) {
        throw new Error('Relay 连接读取失败');
      }
    }
  }

  async saveRelayAttempt(state: RelayConnectionState, onlyIfUnchanged: boolean = false): Promise<boolean> {
    const db = await this.open();
    const body: string = relayStateJson(state);
    try {
      if (!onlyIfUnchanged) {
        await db.executeSql(WRITE_RELAY, [body]);
        return true;
      }
      if (this.loadedRelayStateBody === undefined) return false;
      const match: relationalStore.RdbPredicates = new relationalStore.RdbPredicates('relay_state');
      match.equalTo('id', 1).equalTo('body', this.loadedRelayStateBody);
      const values: relationalStore.ValuesBucket = { body: body };
      if (await db.update(values, match) !== 1) return false;
      this.loadedRelayStateBody = body;
      return true;
    } catch (_) {
      throw new Error('Relay 同步状态保存失败');
    }
  }

  private async storedLedgerBody(tx: relationalStore.Transaction): Promise<string | null> {
    const set = await tx.querySql(READ_LEDGER);
    try {
      if (set.goToFirstRow()) return set.getString(0);
      if (set.rowCount !== 0) throw new Error('账本读取失败');
      return null;
    } finally {
      set.close();
    }
  }

  private async isWidgetRemoved(tx: relationalStore.Transaction, formId: string): Promise<boolean> {
    const set = await tx.querySql(READ_REMOVED_WIDGET, [formId]);
    try {
      if (set.goToFirstRow()) return true;
      if (set.rowCount !== 0) throw new Error('卡片删除状态读取失败');
      return false;
    } finally {
      set.close();
    }
  }

  async activateWidgetForm(formId: string): Promise<void> {
    const db = await this.open();
    await db.executeSql(CLEAR_WIDGET_REMOVED, [formId]);
  }

  async removeWidgetConfig(formId: string): Promise<void> {
    const db = await this.open();
    const tx = await db.createTransaction({ transactionType: relationalStore.TransactionType.IMMEDIATE });
    try {
      await tx.execute(MARK_WIDGET_REMOVED, [formId]);
      const raw = await this.storedLedgerBody(tx);
      if (raw !== null) {
        const ledger = JSON.parse(raw) as Ledger;
        const configs = this.parseLedgerJson(raw).widgetConfigs ?? [];
        if (widgetConfigFor(configs, formId)) {
          ledger.widgetConfigs = configs.filter((config) => config.formId !== formId);
          await tx.execute(UPDATE_LEDGER_BODY, [JSON.stringify(ledger)]);
        }
      }
      await tx.execute(DELETE_SCOPED_WIDGET, [formId]);
      await tx.commit();
    } catch (_) {
      await tx.rollback().catch(() => {});
      throw new Error('卡片配置清理失败');
    }
  }

  /** A null snapshot updates only the body of an existing ledger. */
  async save(value: Ledger, snapshot: WidgetSnapshot | null, previousConfigs: WidgetInstanceConfig[],
    relayState?: RelayConnectionState | null): Promise<void> {
    const db = await this.open();
    const row: SnapshotRow | null = snapshot ? { snapshot: snapshot, theme: value.theme, style: value.widgetStyle } : null;
    const widgetBody = row ? JSON.stringify(row) : null;
    const writeSql = widgetBody === null ? UPDATE_LEDGER_BODY : WRITE_LEDGER;
    let body: string;
    let tx: relationalStore.Transaction | undefined;
    try {
      if (relayState === undefined && previousConfigs.length === 0 && !value.widgetConfigs?.length) {
        body = JSON.stringify(value);
        await db.executeSql(writeSql, widgetBody === null ? [body] : [body, widgetBody]);
      } else {
        // The Relay state and the widget snapshot move together on connection changes.
        tx = await db.createTransaction({ transactionType: relationalStore.TransactionType.IMMEDIATE });
        if (previousConfigs.length > 0 || value.widgetConfigs?.length) {
          const stored = await this.storedLedgerBody(tx);
          const configs = stored !== null ? this.parseLedgerJson(stored).widgetConfigs ?? [] : [];
          const nextConfigs: WidgetInstanceConfig[] = [];
          for (const config of value.widgetConfigs ?? []) {
            if (widgetConfigFor(previousConfigs, config.formId) && !widgetConfigFor(configs, config.formId)) continue;
            if (!await this.isWidgetRemoved(tx, config.formId)) nextConfigs.push(config);
          }
          value.widgetConfigs = nextConfigs;
          for (const config of configs) {
            const next = widgetConfigFor(value.widgetConfigs, config.formId);
            if (config.subscriptionIds && JSON.stringify(config.subscriptionIds) !== JSON.stringify(next?.subscriptionIds)) {
              await tx.execute(DELETE_SCOPED_WIDGET, [config.formId]);
            }
          }
        }
        body = JSON.stringify(value);
        await tx.execute(writeSql, widgetBody === null ? [body] : [body, widgetBody]);
        if (relayState) await tx.execute(WRITE_RELAY, [relayStateJson(relayState)]);
        else if (relayState === null) await tx.execute(DELETE_RELAY);
        await tx.commit();
      }
    } catch (_) {
      await tx?.rollback().catch(() => {});
      throw new Error(relayState === undefined ? '账本保存失败' : 'Relay 状态保存失败');
    }
    this.loadedWidgetLedgerBody = body;
    // Await the mirror before publishing the new snapshot; the controller serializes writers.
    if (widgetBody !== null) await writeWidgetCache(this.context, widgetBody);
  }

  async writeScopedWidgetCache(config: WidgetInstanceConfig, snapshot: WidgetSnapshot, theme: ThemeMode): Promise<void> {
    const body = this.loadedWidgetLedgerBody;
    if (body === undefined || config.subscriptionIds === null) return;
    const db = await this.open();
    const row: ScopedWidgetRow = { config: config, snapshot: snapshot, theme: theme };
    await db.executeSql(WRITE_SCOPED_WIDGET, [config.formId, JSON.stringify(row), body]);
  }

  isWidgetLedgerCurrent(): boolean {
    if (this.loadedWidgetLedgerBody === undefined || !this.database) return false;
    try {
      const set = this.database.querySqlSync('SELECT 1 FROM ledger WHERE id=1 AND body=?', [this.loadedWidgetLedgerBody]);
      try {
        return set.goToFirstRow();
      } finally {
        set.close();
      }
    } catch (_) {
      return false;
    }
  }

  readWidgetFrameSync(formId: string): WidgetFrame {
    const frame: WidgetFrame = { config: null, revision: undefined, theme: 'system', scoped: null };
    const opened = this.database;
    let db: relationalStore.RdbStore | undefined;
    try {
      db = opened ?? relationalStore.getRdbStoreSync(this.context, WIDGET_CONFIG);
      const set = db.querySqlSync(READ_LEDGER);
      try {
        if (set.goToFirstRow()) {
          const ledger = JSON.parse(set.getString(0)) as Ledger;
          if (ledger?.version === 1 && Number.isSafeInteger(ledger.widgetRevision) && ledger.widgetRevision >= 0) {
            frame.config = widgetConfigFor(sanitizeWidgetConfigs(ledger.widgetConfigs), formId);
            frame.revision = ledger.widgetRevision;
            frame.theme = ledger.theme === 'light' || ledger.theme === 'dark' ? ledger.theme : 'system';
          }
        }
      } finally {
        set.close();
      }
    } catch (_) {}
    try {
      if (frame.revision !== undefined && !frame.config?.subscriptionIds) return frame;
      const set = db?.querySqlSync('SELECT body FROM widget_form_cache WHERE form_id=?', [formId]);
      if (!set) return frame;
      try {
        if (set.goToFirstRow()) {
          const row = JSON.parse(set.getString(0)) as ScopedWidgetRow;
          if (row?.config?.formId === formId && row.config.subscriptionIds && row.snapshot &&
            (frame.revision === undefined || JSON.stringify(row.config.subscriptionIds) ===
              JSON.stringify(frame.config?.subscriptionIds))) frame.scoped = row;
        }
      } finally {
        set.close();
      }
    } catch (_) {} finally {
      if (!opened) db?.close().catch(() => {});
    }
    return frame;
  }

  async readLedgerReadOnly(): Promise<Ledger | null> {
    const db = await relationalStore.getRdbStore(this.context, WIDGET_CONFIG);
    try {
      const set = await db.querySql('SELECT body FROM ledger WHERE id=1');
      try {
        if (!set.goToFirstRow()) {
          if (set.rowCount !== 0) throw new Error('账本读取失败');
          return null;
        }
        const body = set.getString(0);
        const ledger = this.parseLedgerJson(body);
        this.loadedWidgetLedgerBody = body;
        return ledger;
      } finally {
        set.close();
      }
    } finally {
      await db.close();
    }
  }

  async readSnapshot(): Promise<SnapshotRow | null> {
    const opened = this.database;
    const db = opened ?? await relationalStore.getRdbStore(this.context, WIDGET_CONFIG);
    try {
      const set = await db.querySql('SELECT widget_snapshot FROM ledger WHERE id=1');
      try {
        if (!set.goToFirstRow()) {
          if (set.rowCount !== 0) throw new Error('卡片快照读取失败');
          return null;
        }
        return JSON.parse(set.getString(0)) as SnapshotRow;
      } finally {
        set.close();
      }
    } finally {
      if (!opened) await db.close();
    }
  }
}
