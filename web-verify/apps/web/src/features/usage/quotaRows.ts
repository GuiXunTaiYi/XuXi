import { assessQuota, compareQuotaUrgency, type QuotaAssessment, type QuotaReading, type Subscription } from '@subpulse/core';
import { fmtSoon } from '../../lib/format';

export interface QuotaRow {
  sub: Subscription;
  main: QuotaAssessment | null;
  fiveHour: QuotaAssessment | null;
  /** The line that leads the row: the weekly / monthly limit, else the 5-hour window. */
  lead: QuotaAssessment;
}

/** Assessed plan limits per active subscription, most urgent first (shared by the usage tab, Today and notifications). */
export function quotaRows(quotas: readonly QuotaReading[], subs: readonly Subscription[], nowMs: number): QuotaRow[] {
  const bySub = new Map<string, Omit<QuotaRow, 'lead'>>();
  for (const q of quotas) {
    const sub = subs.find((s) => s.id === q.subscriptionId && s.status === 'active' && !s.deletedAtUtc);
    if (!sub) continue;
    const row = bySub.get(sub.id) ?? { sub, main: null, fiveHour: null };
    row[q.window === 'five_hour' ? 'fiveHour' : 'main'] = assessQuota(q, nowMs);
    bySub.set(sub.id, row);
  }
  return [...bySub.values()].map((r) => ({ ...r, lead: (r.main ?? r.fiveHour)! })).sort((a, b) => compareQuotaUrgency(a.lead, b.lead));
}

export const quotaPct = (v: number) => `${Math.round(v * 100)}%`;

/** `照现在速度周五用完` — the day only; the hour of a projection is false precision. */
export function runsOutText(a: QuotaAssessment, zone: string, nowMs: number): string {
  return `照现在速度${fmtSoon(a.runsOutAtUtc!, zone, nowMs).replace(/ \d\d:\d\d$/, '')}用完`;
}
