import { addDays } from './localDate';
import { localDateInZone, toEpochMs, zonedParts, zonedTimeToEpochMs } from './timezone';
import { LocalDate, ReminderBackend, ReminderPresentation, ReminderSchedule, ReminderTargetKind, Subscription } from './types';

export const DEFAULT_REMINDER_MINUTES_OF_DAY = 9 * 60;

interface ReminderTarget { kind: ReminderTargetKind; date: LocalDate }

export interface ReminderPlanOptions {
  nowUtc: string | number | Date;
  /** Reminders fire at a wall-clock time in the user's display zone. */
  displayZone: string;
  /** Default 09:00 local. */
  fireMinutesOfDay?: number;
  backend?: ReminderBackend;
}

export function reminderId(subscriptionId: string, billingOccurrence: LocalDate, offsetDays: number): string {
  return `${subscriptionId}:${billingOccurrence}:${offsetDays}`;
}

/** Whether a subscription may still produce future reminders (SPEC §3.4). */
export function isReminderEligible(sub: Subscription): boolean {
  return sub.status === 'active' && !sub.deletedAtUtc && sub.decisionState !== 'cancel_confirmed';
}

/**
 * Desired reminder set for the current cycle. Rules:
 * - `cancel_confirmed` / non-active / deleted → no reminders.
 * - cancel-by target when a deadline is known and the user has not chosen `keep`.
 * - renewal target only when `autoRenew`.
 * - Past dates are excluded. Today's elapsed wall-clock slots use a later slot or an all-day entry.
 * - Same date + offset for both targets → the cancel-by reminder wins (unique id).
 */
export function planReminders(subscriptions: Subscription[], opts: ReminderPlanOptions): ReminderSchedule[] {
  const now = toEpochMs(opts.nowUtc);
  const minutes = opts.fireMinutesOfDay ?? DEFAULT_REMINDER_MINUTES_OF_DAY;
  const today = localDateInZone(now, opts.displayZone);
  const backend = opts.backend ?? 'in_app_queue';
  const out = new Map<string, ReminderSchedule>();
  const fireTimes = new Map<LocalDate, number>();
  let adaptiveSlot: number | undefined;

  for (const sub of subscriptions) {
    if (!isReminderEligible(sub)) continue;
    const targets: ReminderTarget[] = [];
    if (sub.cancelByLocalDate && sub.decisionState !== 'keep') targets.push({ kind: 'cancel_by', date: sub.cancelByLocalDate });
    if (sub.autoRenew) targets.push({ kind: 'renewal', date: sub.nextRenewalLocalDate });

    const offsets = Array.from(new Set<number>(sub.remindOffsetsDays.filter((d) => Number.isInteger(d) && d >= 0))).sort((a, b) => b - a);
    for (const target of targets) {
      for (const offsetDays of offsets) {
        const id = reminderId(sub.id, target.date, offsetDays);
        if (out.has(id)) continue; // cancel_by was pushed first and wins
        const fireDate = addDays(target.date, -offsetDays);
        if (fireDate < today) continue;
        let fireMs = fireTimes.get(fireDate);
        if (fireMs === undefined) {
          fireMs = zonedTimeToEpochMs(fireDate, minutes, opts.displayZone);
          fireTimes.set(fireDate, fireMs);
        }
        const timeRuleKey = `${opts.displayZone}/${new Date(fireMs).toISOString()}`;
        let presentation: ReminderPresentation = 'timed';
        if (fireDate === today && fireMs <= now) {
          if (adaptiveSlot === undefined) adaptiveSlot = sameDaySlot(now, today, opts.displayZone);
          fireMs = adaptiveSlot;
          if (Number.isFinite(fireMs)) {
            presentation = 'same_day_timed';
          } else {
            presentation = 'same_day_all_day';
            fireMs = zonedTimeToEpochMs(today, 0, opts.displayZone);
          }
        }
        out.set(id, {
          id,
          subscriptionId: sub.id,
          billingOccurrence: target.date,
          targetKind: target.kind,
          offsetDays,
          desiredRevision: 1,
          fireAtUtc: new Date(fireMs).toISOString(),
          presentation,
          timeRuleKey,
          backend,
          systemId: null,
          status: 'pending',
          lastError: null,
        });
      }
    }
  }
  return Array.from(out.values()).sort((a, b) => (a.fireAtUtc < b.fireAtUtc ? -1 : a.fireAtUtc > b.fireAtUtc ? 1 : a.id < b.id ? -1 : 1));
}

function sameDaySlot(now: number, today: LocalDate, zone: string): number {
  const min = 60_000;
  // Walk real minutes so a daylight-saving overlap/gap cannot yield an elapsed slot.
  for (let slot = Math.ceil((now + min) / min) * min; slot <= now + 60 * min; slot += min) {
    if (localDateInZone(slot, zone) !== today) break;
    if (zonedParts(slot, zone).minute % 5 === 0) return slot;
  }
  return NaN;
}

export function reminderLocalDate(row: ReminderSchedule): LocalDate {
  return addDays(row.billingOccurrence, -row.offsetDays);
}

export function isUpcomingReminder(row: ReminderSchedule, now: number, today: LocalDate): boolean {
  return row.status !== 'canceled' && (Date.parse(row.fireAtUtc) > now ||
    (reminderLocalDate(row) === today && (row.presentation === 'same_day_all_day' ||
      row.presentation === 'same_day_timed' || row.status === 'scheduled')));
}

function sameTimeRule(previous: ReminderSchedule, desired: ReminderSchedule): boolean {
  if (previous.status === 'canceled' || previous.targetKind !== desired.targetKind) return false;
  const presentation = previous.presentation ?? 'timed';
  if (desired.timeRuleKey === undefined) {
    return previous.fireAtUtc === desired.fireAtUtc && presentation === (desired.presentation ?? 'timed');
  }
  if (previous.timeRuleKey === undefined) {
    // Legacy rows only have the regular 09:00 timestamp as their time rule.
    return desired.timeRuleKey.endsWith('/' + previous.fireAtUtc) &&
      (desired.presentation === 'timed' || !!previous.systemId);
  }
  if (previous.timeRuleKey !== desired.timeRuleKey) return false;
  return presentation !== 'timed' || desired.presentation === 'timed' || !!previous.systemId;
}

/**
 * Reconcile previously persisted reminders with a new desired plan.
 * - Unchanged → previous record kept (status, systemId preserved).
 * - Changed fire time / target → `desiredRevision + 1`, back to `pending`.
 * - No longer desired and still in the future → `canceled` (so a native backend can remove it).
 * - No longer desired and already in the past → dropped.
 */
export function reconcileReminders(
  previous: ReminderSchedule[],
  desired: ReminderSchedule[],
  nowUtc: string | number | Date,
): ReminderSchedule[] {
  const now = toEpochMs(nowUtc);
  const prevById = new Map<string, ReminderSchedule>();
  previous.forEach((r) => prevById.set(r.id, r));
  const out: ReminderSchedule[] = [];
  const seen = new Set<string>();

  for (const d of desired) {
    seen.add(d.id);
    const p = prevById.get(d.id);
    if (!p) {
      out.push(d);
    } else if (sameTimeRule(p, d)) {
      // A persisted same-day slot stays fixed, even after delivery and near midnight.
      if (p.timeRuleKey === undefined && d.timeRuleKey !== undefined) {
        const migrated = copyReminder(p);
        migrated.presentation = p.presentation ?? 'timed';
        migrated.timeRuleKey = d.timeRuleKey;
        out.push(migrated);
      } else {
        out.push(p);
      }
    } else {
      const changed = copyReminder(d);
      changed.desiredRevision = p.desiredRevision + 1;
      changed.systemId = p.systemId ?? null;
      if (changed.systemId) changed.backend = p.backend;
      out.push(changed);
    }
  }
  for (const p of previous) {
    if (seen.has(p.id)) continue;
    const removed = copyReminder(p);
    if (toEpochMs(p.fireAtUtc) <= now && p.status !== 'canceled' && p.presentation !== 'same_day_all_day') {
      // Retain recently due records for the in-app fallback.
      if (now - toEpochMs(p.fireAtUtc) < 7 * 86400000) out.push(removed);
      continue;
    }
    if (p.status === 'canceled' && !p.systemId) continue;
    removed.status = 'canceled';
    out.push(removed);
  }
  return out.sort((a, b) => (a.fireAtUtc < b.fireAtUtc ? -1 : a.fireAtUtc > b.fireAtUtc ? 1 : a.id < b.id ? -1 : 1));
}

/**
 * Reminders whose fire time fell in `(fromUtc, toUtc]` — what a client that was
 * open (or just reopened) should deliver now. Planned as of `fromUtc`, so a
 * reminder that fired while the app was closed is still found on return.
 */
export function copyReminder(r: ReminderSchedule): ReminderSchedule {
  return {
    id: r.id, subscriptionId: r.subscriptionId, billingOccurrence: r.billingOccurrence,
    targetKind: r.targetKind, offsetDays: r.offsetDays, desiredRevision: r.desiredRevision,
    fireAtUtc: r.fireAtUtc, presentation: r.presentation, timeRuleKey: r.timeRuleKey,
    backend: r.backend, systemId: r.systemId, status: r.status, lastError: r.lastError
  };
}

export function sameReminderSchedules(first: ReminderSchedule[], second: ReminderSchedule[]): boolean {
  return first.length === second.length && first.every((a, index) => {
    const b = second[index];
    return a === b || (a.id === b.id && a.subscriptionId === b.subscriptionId &&
      a.billingOccurrence === b.billingOccurrence && a.targetKind === b.targetKind && a.offsetDays === b.offsetDays &&
      a.desiredRevision === b.desiredRevision && a.fireAtUtc === b.fireAtUtc && a.backend === b.backend &&
      a.presentation === b.presentation && a.timeRuleKey === b.timeRuleKey &&
      a.systemId === b.systemId && a.status === b.status && a.lastError === b.lastError);
  });
}
