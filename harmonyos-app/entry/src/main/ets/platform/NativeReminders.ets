import { abilityAccessCtrl, bundleManager, common, Permissions } from '@kit.AbilityKit';
import { calendarManager } from '@kit.CalendarKit';
import { reminderAgentManager } from '@kit.BackgroundTasksKit';
import { notificationManager } from '@kit.NotificationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ReminderSchedule, Subscription } from '../core/types';
import { EDITION_NAME } from '../core/edition';
import { copyReminder, reminderLocalDate } from '../core/reminders';
import { addDays } from '../core/localDate';
import { localDateInZone, zonedTimeToEpochMs } from '../core/timezone';
import { redactSecrets } from '../core/backup';
import { QuotaAssessment, QuotaAlertLevel, isAllowedQuotaWindow, quotaAlertLevel, quotaPeriodKey } from '../core/quota';

const OWNER = 'subpulse://reminder/';
const CAL_ID_PREFIX = 'subpulse:';
const CAL_ACCOUNT: calendarManager.CalendarAccount = {
  name: EDITION_NAME,
  type: calendarManager.CalendarType.LOCAL,
  displayName: `${EDITION_NAME} 订阅提醒`
};
const CALENDAR_PERMS: Permissions[] = [
  'ohos.permission.READ_CALENDAR',
  'ohos.permission.WRITE_CALENDAR'
];
const LIMIT = 24;
const HORIZON = 60 * 86400000;

export type PermissionState = 'off' | 'calendar' | 'denied' | 'unavailable';

export interface NativeSyncStatus {
  permission: PermissionState;
  calendarScheduled: number;
  calendarAllDay: number;
  agentScheduled: number;
  failedCount: number;
  deletedCount: number;
  cleanupPending: boolean;
}

export interface NativeOutcome {
  records: ReminderSchedule[];
  status: NativeSyncStatus;
}

export function emptyNativeSyncStatus(): NativeSyncStatus {
  return {
    permission: 'off', calendarScheduled: 0, calendarAllDay: 0, agentScheduled: 0,
    failedCount: 0, deletedCount: 0, cleanupPending: false
  };
}

function logNativeFailure(operation: string, code: number): void {
  hilog.warn(0x0000, 'SubPulseReminders', '%{public}s failed (%{public}d)', operation, code);
}

function calIdentifier(row: ReminderSchedule): string {
  return CAL_ID_PREFIX + row.id;
}

function missingCalendarPermissions(): Permissions[] {
  try {
    const flags = bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION;
    const info = bundleManager.getBundleInfoForSelfSync(flags);
    const tokenId = info.appInfo.accessTokenId;
    const atManager = abilityAccessCtrl.createAtManager();
    return CALENDAR_PERMS.filter((perm) =>
      atManager.checkAccessTokenSync(tokenId, perm) !== abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED);
  } catch (error) {
    logNativeFailure('CalendarKit checkAccessTokenSync', (error as BusinessError).code ?? 0);
    return CALENDAR_PERMS;
  }
}

export function hasCalendarAccess(): boolean {
  return missingCalendarPermissions().length === 0;
}

export async function requestCalendarAccess(context: common.UIAbilityContext): Promise<boolean> {
  const missing = missingCalendarPermissions();
  if (missing.length === 0) return true;
  const atManager = abilityAccessCtrl.createAtManager();
  try {
    await atManager.requestPermissionsFromUser(context, missing);
  } catch (error) {
    logNativeFailure('CalendarKit requestPermissionsFromUser', (error as BusinessError).code ?? 0);
  }
  const denied = missingCalendarPermissions();
  if (denied.length === 0) return true;
  try {
    const results: abilityAccessCtrl.GrantStatus[] = await atManager.requestPermissionOnSetting(context, denied);
    return (results.length === denied.length &&
      results.every((state) => state === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED)) || hasCalendarAccess();
  } catch (error) {
    const code = (error as BusinessError).code ?? 0;
    logNativeFailure('CalendarKit requestPermissionOnSetting', code);
    if (code === 12100010 || code === 12100011 || hasCalendarAccess()) return hasCalendarAccess();
    // A settings dialog error or a permission that cannot be requested there can be handled in app details.
    try {
      await context.startAbility({
        action: 'ohos.settings.application.details',
        uri: 'package:' + context.abilityInfo.bundleName
      });
    } catch (settingsError) {
      logNativeFailure('CalendarKit open application settings', (settingsError as BusinessError).code ?? 0);
    }
    return hasCalendarAccess();
  }
}

export async function askNotification(context: common.UIAbilityContext): Promise<boolean> {
  try {
    if (await notificationManager.isNotificationEnabled()) return true;
    await notificationManager.requestEnableNotification(context);
    return await notificationManager.isNotificationEnabled();
  } catch (_) {
    return false;
  }
}

export async function openSystemNotificationSettings(context: common.UIAbilityContext): Promise<boolean> {
  try {
    await notificationManager.openNotificationSettings(context);
    return true;
  } catch (_) {
    return false;
  }
}

export async function sendTestNotification(context: common.UIAbilityContext): Promise<string> {
  let enabled = false;
  try {
    enabled = await notificationManager.isNotificationEnabled();
    if (!enabled) {
      await notificationManager.requestEnableNotification(context);
      enabled = await notificationManager.isNotificationEnabled();
    }
  } catch (_) {
    enabled = false;
  }
  if (!enabled) {
    try {
      await notificationManager.openNotificationSettings(context);
    } catch (_) {}
    return '通知权限未开启，已为你打开系统通知设置';
  }
  try {
    const req: notificationManager.NotificationRequest = {
      id: 26001,
      notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
      content: {
        notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal: {
          title: 'SubPulse 提醒测试',
          text: '系统通知通道正常，订阅取消截止与续费日程将准时提醒你。',
          additionalText: '本地离线提醒'
        }
      }
    };
    await notificationManager.publish(req);
    return '测试通知已发送，请查看顶部状态栏';
  } catch (error) {
    const code = (error as BusinessError).code;
    return `通知发送失败（错误码 ${code ?? '未知'}），请检查系统通知开关`;
  }
}

interface AgentCleanup {
  activeIds: Set<string>;
  listFailed: boolean;
  cancelFailed: boolean;
}

async function cancelOwnedAgentReminders(rows: ReminderSchedule[], status: NativeSyncStatus): Promise<AgentCleanup> {
  const activeIds = new Set<string>();
  let active: reminderAgentManager.ReminderInfo[];
  try {
    active = await reminderAgentManager.getAllValidReminders();
  } catch (error) {
    logNativeFailure('ReminderAgent getAllValidReminders', (error as BusinessError).code ?? 0);
    const listFailed = rows.some((row) => row.backend === 'native_reminder' && !!row.systemId);
    if (listFailed) status.failedCount += 1;
    return { activeIds, listFailed, cancelFailed: false };
  }
  for (const info of active) {
    if (!info.reminderReq.wantAgent?.uri?.startsWith(OWNER)) continue;
    try {
      await reminderAgentManager.cancelReminder(info.reminderId);
      status.deletedCount += 1;
    } catch (error) {
      logNativeFailure('ReminderAgent cancelReminder', (error as BusinessError).code ?? 0);
      activeIds.add(String(info.reminderId));
      status.failedCount += 1;
    }
  }
  status.agentScheduled = activeIds.size;
  return { activeIds, listFailed: false, cancelFailed: activeIds.size > 0 };
}

async function openSubPulseCalendar(context: common.UIAbilityContext, enabled: boolean): Promise<calendarManager.Calendar | null> {
  const mgr = calendarManager.getCalendarManager(context);
  try {
    return await mgr.getCalendar(CAL_ACCOUNT);
  } catch (error) {
    if ((error as BusinessError).code !== 23900003) throw (error as Error);
    return enabled ? await mgr.createCalendar(CAL_ACCOUNT) : null;
  }
}

/** Builds the exact CalendarKit payload for both timed alerts and visibility-only entries. */
export function calendarEventForReminder(row: ReminderSchedule, sub: Subscription, zone: string): calendarManager.Event {
  const isAllDay = row.presentation === 'same_day_all_day';
  const startTime = Date.parse(row.fireAtUtc);
  const endTime = isAllDay
    ? zonedTimeToEpochMs(addDays(reminderLocalDate(row), 1), 0, zone)
    : startTime + 30 * 60_000;
  const kind = row.targetKind === 'cancel_by' ? '退订截止' : '即将续费';
  const offset = row.offsetDays === 0 ? '当天提醒' : `提前 ${row.offsetDays} 天提醒`;
  return {
    type: calendarManager.EventType.NORMAL,
    title: `[${kind}] ${redactSecrets(sub.name).slice(0, 48)}`,
    description: `${EDITION_NAME} · ${kind} ${row.billingOccurrence}（${isAllDay ? '无定时提醒' : offset}）`,
    startTime, endTime, isAllDay, timeZone: zone, reminderTime: isAllDay ? [] : [0],
    identifier: calIdentifier(row)
  };
}

function sameCalendarEvent(current: calendarManager.Event, desired: calendarManager.Event): boolean {
  const times = current.reminderTime ?? [];
  const expected = desired.reminderTime ?? [];
  return current.type === desired.type && current.title === desired.title &&
    current.description === desired.description && current.startTime === desired.startTime &&
    current.endTime === desired.endTime && (current.isAllDay === true) === desired.isAllDay &&
    times.length === expected.length && times.every((time, index) => time === expected[index]);
}

function setFallback(row: ReminderSchedule, label: string, keepId: boolean, failed: boolean = false): void {
  if (!keepId) {
    row.backend = 'in_app_queue';
    row.systemId = null;
  }
  if (row.status !== 'canceled') row.status = failed ? 'failed' : 'degraded';
  row.lastError = row.status === 'canceled' && !keepId ? null : label;
}

async function syncCalendarEvents(
  cal: calendarManager.Calendar, existing: calendarManager.Event[], rows: ReminderSchedule[],
  subscriptions: Map<string, Subscription>, enabled: boolean, zone: string, now: number,
  agent: AgentCleanup, status: NativeSyncStatus
): Promise<void> {
  const today = localDateInZone(now, zone);
  const events = new Map<string, calendarManager.Event>();
  const staleEvents = new Map<number, string>();
  for (const ev of existing) {
    const ident = ev.identifier ?? '';
    if (!ident.startsWith(CAL_ID_PREFIX) || ev.id === undefined) continue;
    if (events.has(ident)) staleEvents.set(ev.id, ident);
    else events.set(ident, ev);
  }
  const targets = enabled ? rows.filter((row) => {
    if (row.status === 'canceled') return false;
    const start = Date.parse(row.fireAtUtc);
    if (start > now) return start <= now + HORIZON;
    if (reminderLocalDate(row) !== today) return false;
    return row.presentation === 'same_day_all_day' || events.get(calIdentifier(row))?.startTime === start;
  }).slice(0, LIMIT) : [];
  const targetIds = new Set<string>(targets.map((row) => calIdentifier(row)));
  events.forEach((ev, ident) => {
    if (!targetIds.has(ident) && ev.id !== undefined) staleEvents.set(ev.id, ident);
  });

  const blockedIdentifiers = new Set<string>();
  if (staleEvents.size > 0) {
    try {
      await cal.deleteEvents(Array.from(staleEvents.keys()));
      status.deletedCount += staleEvents.size;
    } catch (error) {
      logNativeFailure('CalendarKit deleteEvents', (error as BusinessError).code ?? 0);
      // A failed batch can leave any of its events active. Re-list before writing those identifiers.
      staleEvents.forEach((ident) => { blockedIdentifiers.add(ident); });
      status.cleanupPending = true;
      status.failedCount += staleEvents.size;
    }
  }

  let configFailed = false;
  if (targets.some((row) => row.presentation !== 'same_day_all_day' && Date.parse(row.fireAtUtc) > now)) {
    try {
      const config = cal.getConfig();
      if (config.enableReminder !== true) await cal.setConfig({ enableReminder: true, color: config.color ?? '#D97706' });
    } catch (error) {
      logNativeFailure('CalendarKit reminder config', (error as BusinessError).code ?? 0);
      configFailed = true;
      status.failedCount += 1;
    }
  }

  for (const row of rows) {
    const ident = calIdentifier(row);
    const prev = events.get(ident);
    const keepAgent = row.backend === 'native_reminder' && !!row.systemId &&
      (agent.listFailed || agent.activeIds.has(row.systemId));
    const blocked = blockedIdentifiers.has(ident);
    if (blocked && !keepAgent && prev?.id !== undefined) {
      row.backend = 'calendar_fallback';
      row.systemId = String(prev.id);
    }
    const keepCalendar = blocked && row.backend === 'calendar_fallback' && !!row.systemId;
    if (!targets.includes(row)) {
      if (enabled && row.status !== 'canceled' && reminderLocalDate(row) < today && !keepAgent && !keepCalendar) {
        // Preserve the history of delivered timed rows without keeping a deleted event ID.
        row.systemId = null;
      } else {
        setFallback(row, keepAgent || keepCalendar ? '旧系统提醒清理待确认' :
          (!enabled ? '系统提醒未启用' : (Date.parse(row.fireAtUtc) <= now && row.presentation !== 'same_day_all_day'
            ? '定时提醒时间已过' : '超出近期系统日历排程窗口')), keepAgent || keepCalendar);
      }
      continue;
    }
    if (blocked) {
      setFallback(row, '旧系统日程删除失败，稍后自动重试', keepCalendar || keepAgent, true);
      status.failedCount += 1;
      continue;
    }
    const sub = subscriptions.get(row.subscriptionId);
    if (!sub || keepAgent || (agent.cancelFailed && prev === undefined && row.presentation !== 'same_day_all_day')) {
      setFallback(row, sub ? '旧代理提醒撤销待确认' : '订阅已不存在', keepAgent || prev !== undefined, true);
      status.failedCount += 1;
      continue;
    }
    const event = calendarEventForReminder(row, sub, zone);
    try {
      let id = prev?.id;
      if (event.isAllDay || event.startTime > Math.max(now, Date.now())) {
        if (id === undefined) id = await cal.addEvent(event);
        else if (prev && !sameCalendarEvent(prev, event)) {
          event.id = id;
          await cal.updateEvent(event);
        }
      } else if (!prev || prev.isAllDay === true || prev.startTime !== event.startTime) {
        // The timed slot expired while syncing. Never create or re-arm it with a past start.
        setFallback(row, '定时提醒时间已过', prev !== undefined);
        continue;
      }
      row.backend = 'calendar_fallback';
      row.systemId = String(id);
      row.status = 'scheduled';
      row.lastError = configFailed && !event.isAllDay ? '系统日历提醒配置未确认' : null;
      if (event.isAllDay) status.calendarAllDay += 1;
      else status.calendarScheduled += 1;
    } catch (error) {
      logNativeFailure('CalendarKit write event', (error as BusinessError).code ?? 0);
      if (prev?.id !== undefined) {
        row.backend = 'calendar_fallback';
        row.systemId = String(prev.id);
      }
      setFallback(row, '写入系统日历失败，稍后自动重试', prev?.id !== undefined, true);
      status.failedCount += 1;
    }
  }
}

export async function syncNative(
  context: common.UIAbilityContext, records: ReminderSchedule[], subscriptions: Subscription[], enabled: boolean,
  cleanupPending: boolean, zone: string, now: number
): Promise<NativeOutcome> {
  const rows = records.map((row) => copyReminder(row));
  const status = emptyNativeSyncStatus();
  const hasTrackedCalendar = rows.some((row) => row.backend === 'calendar_fallback' && !!row.systemId);
  const agent = await cancelOwnedAgentReminders(rows, status);
  status.cleanupPending = agent.listFailed || agent.cancelFailed;
  const hasAccess = hasCalendarAccess();
  if (hasAccess) {
    try {
      const cal = await openSubPulseCalendar(context, enabled);
      if (cal) {
        const events = await cal.getEvents();
        const bySubscription = new Map<string, Subscription>(subscriptions.map((sub): [string, Subscription] => [sub.id, sub]));
        await syncCalendarEvents(cal, events, rows, bySubscription, enabled, zone, now, agent, status);
      } else {
        for (const row of rows) {
          const keepAgent = row.backend === 'native_reminder' && !!row.systemId &&
            (agent.listFailed || agent.activeIds.has(row.systemId));
          setFallback(row, keepAgent ? '旧代理提醒清理待核验' : '系统提醒未启用', keepAgent);
        }
      }
      if (enabled) status.permission = 'calendar';
      return { records: rows, status };
    } catch (error) {
      logNativeFailure('CalendarKit open or read calendar', (error as BusinessError).code ?? 0);
      status.failedCount += 1;
    }
  }
  if (enabled) status.permission = hasAccess && hasCalendarAccess() ? 'unavailable' : 'denied';
  status.cleanupPending = status.cleanupPending || cleanupPending || (!enabled && hasTrackedCalendar) ||
    rows.some((row) => row.status === 'canceled' && row.backend === 'calendar_fallback' && !!row.systemId);
  if (!enabled && status.cleanupPending && !hasCalendarAccess()) status.permission = 'denied';
  for (const row of rows) {
    const keepCalendar = row.backend === 'calendar_fallback' && !!row.systemId;
    const keepAgent = row.backend === 'native_reminder' && !!row.systemId &&
      (agent.listFailed || agent.activeIds.has(row.systemId));
    setFallback(row, keepAgent ? '旧代理提醒清理待核验' :
      (enabled ? (status.permission === 'denied' ? '待授权日历读写权限' : '系统日历暂不可用') :
        (keepCalendar ? '旧系统日程待清理' : '系统提醒未启用')), keepCalendar || keepAgent,
      enabled && status.permission === 'unavailable');
  }
  return { records: rows, status };
}

/* ---------- Weekly / Monthly Quota Low-Level Alerts (NotificationKit) ---------- */

interface SentQuotaMark {
  level: QuotaAlertLevel;
  resetAtMs: number;
}

const sentQuotaAlerts = new Map<string, SentQuotaMark>();
let nextQuotaNotifId = 26100;

export interface QuotaAlertItem {
  name: string;
  assessment: QuotaAssessment;
}

export async function notifyQuotaAlerts(items: QuotaAlertItem[], enabled: boolean, nowMs: number): Promise<void> {
  // Prune expired periods so map stays bounded
  sentQuotaAlerts.forEach((mark: SentQuotaMark, k: string) => {
    if (mark.resetAtMs > 0 && nowMs >= mark.resetAtMs) sentQuotaAlerts.delete(k);
  });
  if (!enabled || items.length === 0) return;
  let notifOk = false;
  try {
    notifOk = await notificationManager.isNotificationEnabled();
  } catch (_) {
    notifOk = false;
  }
  if (!notifOk) return;

  for (const item of items) {
    if (!isAllowedQuotaWindow(item.assessment.reading.window as string)) continue;
    const level = quotaAlertLevel(item.assessment);
    if (level === 0) continue;
    const key = quotaPeriodKey(item.assessment.reading);
    const prev = sentQuotaAlerts.get(key)?.level ?? 0;
    if (prev >= level) continue;

    const winLabel = item.assessment.reading.window === 'monthly' ? '本月' : '本周';
    const pct = Math.round((item.assessment.remainingFraction ?? 0) * 100);
    const title = level === 3
      ? `${item.name}：${winLabel}额度已用完`
      : level === 2
        ? `${item.name}：照当前速度重置前将用完`
        : `${item.name}：${winLabel}额度只剩 ${pct}%`;
    const text = level === 3
      ? '等待周期重置，可在 SubPulse「用量」查看详情。'
      : `${winLabel}剩余 ${pct}%，打开 SubPulse 查看剩余额度与重置时间。`;

    try {
      const req: notificationManager.NotificationRequest = {
        id: nextQuotaNotifId++,
        notificationSlotType: notificationManager.SlotType.SERVICE_INFORMATION,
        content: {
          notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
          normal: {
            title: title,
            text: text,
            additionalText: '套餐额度提醒'
          }
        }
      };
      await notificationManager.publish(req);
      // Commit dedupe mark ONLY after publish succeeds (Codex + Kimi P1)
      const resetMs = Date.parse(item.assessment.resetAtUtc);
      sentQuotaAlerts.set(key, { level: level, resetAtMs: Number.isFinite(resetMs) ? resetMs : nowMs + 7 * 86400_000 });
    } catch (_) {
      // Publish failed; leave unmarked so next cycle can retry.
    }
  }
}
