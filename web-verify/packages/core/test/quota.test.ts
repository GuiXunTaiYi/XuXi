import { describe, expect, it } from 'vitest';
import { assessQuota, buildWidgetSnapshot, compareQuotaUrgency, quotaAlertLevel, quotaPeriodKey, WIDGET_MAX_QUOTAS, type QuotaReading, type Subscription } from '../src';

const H = 3_600_000;
const D = 24 * H;
const NOW = Date.parse('2026-11-26T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

/** Weekly window that started `startedDaysAgo` days before NOW, read `readMinutesAgo` minutes ago. */
function weekly(remainingFraction: number, startedDaysAgo: number, readMinutesAgo = 5): QuotaReading {
  const start = NOW - startedDaysAgo * D;
  return {
    subscriptionId: 'sub-a',
    window: 'weekly',
    remainingFraction,
    windowStartUtc: iso(start),
    resetAtUtc: iso(start + 7 * D),
    observedAtUtc: iso(NOW - readMinutesAgo * 60_000),
  };
}

describe('quota assessment', () => {
  it('is ok when the pace so far lasts until the reset', () => {
    // 36 % used in 3.6 days → 0.1 per day → 6.4 days left, reset in 3.4 days.
    const a = assessQuota(weekly(0.64, 3.6, 0), NOW);
    expect(a.state).toBe('ok');
    expect(a.remainingFraction).toBe(0.64);
    expect(a.runsOutAtUtc).toBeNull();
  });

  it('projects when the limit runs out before the reset', () => {
    // 80 % used in 4 days → 0.2 per day → 20 % lasts 1 more day; reset is in 3 days.
    const a = assessQuota(weekly(0.2, 4, 0), NOW);
    expect(a.state).toBe('runs_out');
    expect(a.runsOutAtUtc).toBe(iso(NOW + D));
  });

  it('projects from the reading time, not from now', () => {
    const a = assessQuota(weekly(0.2, 4, 60), NOW);
    // Read an hour ago: 80 % used over (4 days − 1 h), so it lasts a quarter of that after the reading.
    expect(a.runsOutAtUtc).toBe(iso(NOW - H + (4 * D - H) / 4));
  });

  it('reports a used-up limit as exhausted', () => {
    expect(assessQuota(weekly(0, 2), NOW).state).toBe('exhausted');
  });

  it('treats an untouched window as ok, even right after it starts', () => {
    expect(assessQuota(weekly(1, 0.5), NOW).state).toBe('ok');
    expect(assessQuota({ ...weekly(1, 0, 0) }, NOW).state).toBe('ok');
  });

  it('never shows an old number: stale readings are unknown', () => {
    const a = assessQuota(weekly(0.5, 3, 25 * 60), NOW);
    expect(a).toMatchObject({ state: 'unknown', unknownReason: 'stale', remainingFraction: null });
    const fiveHour: QuotaReading = { ...weekly(0.9, 0), window: 'five_hour', windowStartUtc: iso(NOW - 2 * H), resetAtUtc: iso(NOW + 3 * H), observedAtUtc: iso(NOW - 31 * 60_000) };
    expect(assessQuota(fiveHour, NOW).unknownReason).toBe('stale');
    expect(assessQuota({ ...fiveHour, observedAtUtc: iso(NOW - 29 * 60_000) }, NOW).state).toBe('ok');
  });

  it('is unknown once the window has reset since the reading', () => {
    const r = weekly(0.1, 6.9, 10);
    expect(assessQuota(r, NOW + 0.2 * D)).toMatchObject({ state: 'unknown', unknownReason: 'reset_since_reading', remainingFraction: null });
  });

  it('rejects inconsistent readings instead of guessing', () => {
    for (const bad of [
      { ...weekly(0.5, 2), remainingFraction: 1.2 },
      { ...weekly(0.5, 2), remainingFraction: -0.1 },
      { ...weekly(0.5, 2), remainingFraction: Number.NaN },
      { ...weekly(0.5, 2), resetAtUtc: iso(NOW - 3 * D) },
      { ...weekly(0.5, 2), observedAtUtc: iso(NOW - 3 * D) },
      { ...weekly(0.5, 2), windowStartUtc: 'not a date' },
    ]) {
      expect(assessQuota(bad, NOW)).toMatchObject({ state: 'unknown', unknownReason: 'invalid' });
    }
  });

  it('orders by urgency: used up, running out, least left, unknown last', () => {
    const list = [weekly(0.9, 1), weekly(0.5, 3, 30 * 60), weekly(0.2, 4), weekly(0, 2), weekly(0.4, 6)].map((r) => assessQuota(r, NOW));
    expect(list.sort(compareQuotaUrgency).map((a) => [a.state, a.remainingFraction])).toEqual([
      ['exhausted', 0],
      ['runs_out', 0.2],
      ['ok', 0.4],
      ['ok', 0.9],
      ['unknown', null],
    ]);
  });
});

describe('quota alerts', () => {
  it('rises from none to low, runs-out and used-up', () => {
    expect(quotaAlertLevel(assessQuota(weekly(0.64, 3.6, 0), NOW))).toBe(0);
    expect(quotaAlertLevel(assessQuota(weekly(0.15, 6.5, 0), NOW))).toBe(1);
    expect(quotaAlertLevel(assessQuota(weekly(0.2, 4, 0), NOW))).toBe(2);
    expect(quotaAlertLevel(assessQuota(weekly(0, 2), NOW))).toBe(3);
  });

  it('stays quiet for 5-hour windows and unknown readings', () => {
    const fiveHour: QuotaReading = { ...weekly(0, 0), window: 'five_hour', windowStartUtc: iso(NOW - 2 * H), resetAtUtc: iso(NOW + 3 * H), observedAtUtc: iso(NOW) };
    expect(assessQuota(fiveHour, NOW).state).toBe('exhausted');
    expect(quotaAlertLevel(assessQuota(fiveHour, NOW))).toBe(0);
    expect(quotaAlertLevel(assessQuota(weekly(0.05, 3, 25 * 60), NOW))).toBe(0);
  });

  it('keys alerts by window period, so a new week starts fresh', () => {
    const r = weekly(0.1, 3);
    expect(quotaPeriodKey(r)).toBe(`sub-a:weekly:${r.resetAtUtc}`);
    expect(quotaPeriodKey({ ...r, resetAtUtc: iso(NOW + 9 * D) })).not.toBe(quotaPeriodKey(r));
  });
});

describe('widget snapshot quotas', () => {
  const sub = (id: string, over: Partial<Subscription> = {}): Subscription => ({
    id,
    name: id.toUpperCase(),
    category: 'chat',
    status: 'active',
    billingZone: 'UTC',
    anchorDay: 1,
    monthEndPolicy: 'clamp_to_month_end',
    nextRenewalLocalDate: '2026-12-01',
    renewalAtUtc: null,
    cancelByLocalDate: null,
    cancelActionUrl: null,
    decisionState: 'undecided',
    autoRenew: true,
    remindOffsetsDays: [],
    notes: '',
    createdAtUtc: '2026-01-01T00:00:00.000Z',
    updatedAtUtc: '2026-01-01T00:00:00.000Z',
    deletedAtUtc: null,
    ...over,
  });
  const base = { terms: [], fxRates: [], displayCurrency: 'USD', displayZone: 'UTC', nowUtc: NOW };
  const r = (subscriptionId: string, rem: number, startedDaysAgo: number): QuotaReading => ({ ...weekly(rem, startedDaysAgo), subscriptionId });

  it('has one line per active subscription, weekly over the 5-hour window, most urgent first', () => {
    const fiveHour: QuotaReading = { ...r('a', 0.9, 0), window: 'five_hour', windowStartUtc: iso(NOW - 2 * H), resetAtUtc: iso(NOW + 3 * H) };
    const w = buildWidgetSnapshot({
      ...base,
      subscriptions: [sub('a'), sub('b'), sub('c', { status: 'paused' }), sub('d', { deletedAtUtc: iso(NOW) }), sub('e')],
      quotas: [fiveHour, r('a', 0.64, 3.6), r('b', 0.2, 4), r('c', 0.1, 2), r('d', 0.1, 2), { ...r('e', 0.5, 3), observedAtUtc: iso(NOW - 2 * D) }],
    });
    expect(w.quotas?.map((q) => [q.name, q.window, q.state, q.remainingFraction])).toEqual([
      ['B', 'weekly', 'runs_out', 0.2],
      ['A', 'weekly', 'ok', 0.64],
      ['E', 'weekly', 'unknown', null],
    ]);
    expect(w.quotas?.[0]?.runsOutAtUtc).toBe(iso(NOW - 5 * 60_000 + (4 * D - 5 * 60_000) / 4));
  });

  it('falls back to the 5-hour window, caps the list, and leaves the field out without data', () => {
    const subs = ['a', 'b', 'c', 'd', 'e'].map((id) => sub(id));
    const only5h: QuotaReading = { ...r('a', 0.5, 0), window: 'five_hour', windowStartUtc: iso(NOW - 2 * H), resetAtUtc: iso(NOW + 3 * H) };
    const w = buildWidgetSnapshot({ ...base, subscriptions: subs, quotas: [only5h, ...['b', 'c', 'd', 'e'].map((id) => r(id, 0.9, 1))] });
    expect(w.quotas).toHaveLength(WIDGET_MAX_QUOTAS);
    expect(buildWidgetSnapshot({ ...base, subscriptions: subs, quotas: [only5h] }).quotas?.[0]?.window).toBe('five_hour');
    expect(buildWidgetSnapshot({ ...base, subscriptions: subs }).quotas).toBeUndefined();
  });
});
