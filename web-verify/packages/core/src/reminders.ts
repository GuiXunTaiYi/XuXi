import { addDays } from './localDate';
import { toEpochMs, zonedTimeToEpochMs } from './timezone';
import type { LocalDate, ReminderBackend, ReminderSchedule, ReminderTargetKind, Subscription } from './types';

export const DEFAULT_REMINDER_MINUTES_OF_DAY = 9 * 60;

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
 * - Reminders whose fire time has already passed are not scheduled.
 * - Same date + offset for both targets → the cancel-by reminder wins (unique id).
 */
export function planReminders(subscriptions: readonly Subscription[], opts: ReminderPlanOptions): ReminderSchedule[] {
  const now = toEpochMs(opts.nowUtc);
  const minutes = opts.fireMinutesOfDay ?? DEFAULT_REMINDER_MINUTES_OF_DAY;
  const backend = opts.backend ?? 'in_app_queue';
  const out = new Map<string, ReminderSchedule>();

  for (const sub of subscriptions) {
    if (!isReminderEligible(sub)) continue;
    const targets: Array<{ kind: ReminderTargetKind; date: LocalDate }> = [];
    if (sub.cancelByLocalDate && sub.decisionState !== 'keep') targets.push({ kind: 'cancel_by', date: sub.cancelByLocalDate });
    if (sub.autoRenew) targets.push({ kind: 'renewal', date: sub.nextRenewalLocalDate });

    const offsets = [...new Set(sub.remindOffsetsDays.filter((d) => Number.isInteger(d) && d >= 0))].sort((a, b) => b - a);
    for (const target of targets) {
      for (const offsetDays of offsets) {
        const id = reminderId(sub.id, target.date, offsetDays);
        if (out.has(id)) continue; // cancel_by was pushed first and wins
        const fireMs = zonedTimeToEpochMs(addDays(target.date, -offsetDays), minutes, opts.displayZone);
        if (fireMs <= now) continue;
        out.set(id, {
          id,
          subscriptionId: sub.id,
          billingOccurrence: target.date,
          targetKind: target.kind,
          offsetDays,
          desiredRevision: 1,
          fireAtUtc: new Date(fireMs).toISOString(),
          backend,
          systemId: null,
          status: 'pending',
          lastError: null,
        });
      }
    }
  }
  return [...out.values()].sort((a, b) => (a.fireAtUtc < b.fireAtUtc ? -1 : a.fireAtUtc > b.fireAtUtc ? 1 : a.id < b.id ? -1 : 1));
}

/**
 * Reconcile previously persisted reminders with a new desired plan.
 * - Unchanged → previous record kept (status, systemId preserved).
 * - Changed fire time / target → `desiredRevision + 1`, back to `pending`.
 * - No longer desired and still in the future → `canceled` (so a native backend can remove it).
 * - No longer desired and already in the past → dropped.
 */
export function reconcileReminders(
  previous: readonly ReminderSchedule[],
  desired: readonly ReminderSchedule[],
  nowUtc: string | number | Date,
): ReminderSchedule[] {
  const now = toEpochMs(nowUtc);
  const prevById = new Map(previous.map((r) => [r.id, r]));
  const out: ReminderSchedule[] = [];
  const seen = new Set<string>();

  for (const d of desired) {
    seen.add(d.id);
    const p = prevById.get(d.id);
    if (!p) {
      out.push(d);
    } else if (p.status !== 'canceled' && p.fireAtUtc === d.fireAtUtc && p.targetKind === d.targetKind) {
      out.push(p);
    } else {
      out.push({ ...d, desiredRevision: p.desiredRevision + 1, systemId: p.systemId ?? null, status: 'pending', lastError: null });
    }
  }
  for (const p of previous) {
    if (seen.has(p.id)) continue;
    if (toEpochMs(p.fireAtUtc) <= now) continue;
    out.push(p.status === 'canceled' ? p : { ...p, status: 'canceled' });
  }
  return out.sort((a, b) => (a.fireAtUtc < b.fireAtUtc ? -1 : a.fireAtUtc > b.fireAtUtc ? 1 : a.id < b.id ? -1 : 1));
}

/**
 * Reminders whose fire time fell in `(fromUtc, toUtc]` — what a client that was
 * open (or just reopened) should deliver now. Planned as of `fromUtc`, so a
 * reminder that fired while the app was closed is still found on return.
 */
export function dueReminders(
  subscriptions: readonly Subscription[],
  opts: { fromUtc: string | number | Date; toUtc: string | number | Date; displayZone: string; fireMinutesOfDay?: number },
): ReminderSchedule[] {
  const to = toEpochMs(opts.toUtc);
  return planReminders(subscriptions, { nowUtc: opts.fromUtc, displayZone: opts.displayZone, fireMinutesOfDay: opts.fireMinutesOfDay }).filter(
    (r) => toEpochMs(r.fireAtUtc) <= to,
  );
}
