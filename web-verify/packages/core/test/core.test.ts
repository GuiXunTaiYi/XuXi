import { describe, expect, it } from 'vitest';
import {
  addDays,
  advanceRenewal,
  assignUsageItem,
  buildDecisionQueue,
  buildWidgetSnapshot,
  convertMinor,
  convertTotals,
  countPendingDecisions,
  coverageRatio,
  createBackup,
  diffDays,
  formatTokenCount,
  fromEpochDay,
  isSnapshotStale,
  isValidLocalDate,
  localDateInZone,
  minorToDecimalString,
  parseBackup,
  parseMajorToMinor,
  planReminders,
  projectUpcomingCharges,
  reconcileReminders,
  redactSecrets,
  renewalsInWindow,
  retreatRenewal,
  rollForwardSubscription,
  selectRate,
  serializeBackup,
  startOfLocalDayUtc,
  summarizeUsage,
  toEpochDay,
  uuidv7,
  UUID_V7_RE,
  weekdayIndex,
  zonedTimeToEpochMs,
  type FxRate,
  type SourceCoverage,
  type Subscription,
  type SubscriptionTerm,
  type UsageAllocationItem,
} from '../src/index';

const NOW = '2026-11-25T04:00:00.000Z';

function sub(over: Partial<Subscription> & { id: string }): Subscription {
  return {
    name: over.id,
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
    remindOffsetsDays: [3, 1],
    notes: '',
    createdAtUtc: '2026-01-01T00:00:00.000Z',
    updatedAtUtc: '2026-01-01T00:00:00.000Z',
    deletedAtUtc: null,
    ...over,
  };
}

function term(subscriptionId: string, over: Partial<SubscriptionTerm> = {}): SubscriptionTerm {
  return {
    id: `${subscriptionId}-t${over.effectiveFromLocalDate ?? ''}`,
    subscriptionId,
    effectiveFromLocalDate: '2026-01-01',
    amountMinor: 2000,
    currency: 'USD',
    cycleUnit: 'month',
    cycleInterval: 1,
    ...over,
  };
}

describe('localDate', () => {
  it('round-trips epoch days across centuries', () => {
    for (const d of ['1970-01-01', '1900-03-01', '2000-02-29', '2028-02-29', '2100-12-31', '1969-12-31']) {
      expect(fromEpochDay(toEpochDay(d))).toBe(d);
    }
    expect(toEpochDay('1970-01-01')).toBe(0);
    expect(toEpochDay('1969-12-31')).toBe(-1);
  });
  it('validates dates including leap rules', () => {
    expect(isValidLocalDate('2028-02-29')).toBe(true);
    expect(isValidLocalDate('2026-02-29')).toBe(false);
    expect(isValidLocalDate('2100-02-29')).toBe(false);
    expect(isValidLocalDate('2026-13-01')).toBe(false);
    expect(isValidLocalDate('2026-1-01')).toBe(false);
  });
  it('adds/diffs days and weekday', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(diffDays('2026-11-25', '2026-12-25')).toBe(30);
    expect(weekdayIndex('2026-11-25')).toBe(2); // Wednesday
  });
});

describe('cycle', () => {
  const monthly = { anchorDay: 31, cycleUnit: 'month' as const, cycleInterval: 1, monthEndPolicy: 'clamp_to_month_end' as const };
  it('quarterly cycles keep the anchor', () => {
    expect(advanceRenewal('2026-11-30', { ...monthly, cycleInterval: 3 })).toBe('2027-02-28');
    expect(advanceRenewal('2027-02-28', { ...monthly, cycleInterval: 3 })).toBe('2027-05-31');
  });
  it('lists renewals inside an inclusive window and skips past ones', () => {
    const weekly = { anchorDay: 1, cycleUnit: 'week' as const, cycleInterval: 1, monthEndPolicy: 'clamp_to_month_end' as const };
    expect(renewalsInWindow('2026-11-18', weekly, '2026-11-25', '2026-12-09')).toEqual(['2026-11-25', '2026-12-02', '2026-12-09']);
  });
  it('steps back one cycle with the same anchor rules', () => {
    expect(retreatRenewal('2026-03-31', monthly)).toBe('2026-02-28');
    expect(retreatRenewal('2026-02-28', monthly)).toBe('2026-01-31');
    expect(retreatRenewal('2026-01-15', { ...monthly, anchorDay: 15 })).toBe('2025-12-15');
    expect(retreatRenewal('2026-03-06', { ...monthly, cycleUnit: 'week', cycleInterval: 2 })).toBe('2026-02-20');
  });
  it('rejects invalid rules', () => {
    expect(() => advanceRenewal('2026-01-01', { ...monthly, cycleInterval: 0 })).toThrow();
    expect(() => advanceRenewal('2026-01-01', { ...monthly, anchorDay: 32 })).toThrow();
  });
});

describe('timezone', () => {
  it('maps UTC+05:45 and UTC-09:30 midnights', () => {
    expect(startOfLocalDayUtc('2026-06-01', 'Asia/Kathmandu')).toBe('2026-05-31T18:15:00.000Z');
    expect(startOfLocalDayUtc('2026-06-01', 'Pacific/Marquesas')).toBe('2026-06-01T09:30:00.000Z');
  });
  it('DST transition days are 23h / 25h long but keep their calendar date', () => {
    const springStart = Date.parse(startOfLocalDayUtc('2026-03-08', 'America/Los_Angeles'));
    const springEnd = Date.parse(startOfLocalDayUtc('2026-03-09', 'America/Los_Angeles'));
    expect((springEnd - springStart) / 3_600_000).toBe(23);
    const fallStart = Date.parse(startOfLocalDayUtc('2026-11-01', 'America/Los_Angeles'));
    const fallEnd = Date.parse(startOfLocalDayUtc('2026-11-02', 'America/Los_Angeles'));
    expect((fallEnd - fallStart) / 3_600_000).toBe(25);
    expect(localDateInZone(springStart, 'America/Los_Angeles')).toBe('2026-03-08');
    expect(localDateInZone(fallEnd - 1, 'America/Los_Angeles')).toBe('2026-11-01');
  });
  it('non-existent wall time resolves after the gap; ambiguous resolves to the first', () => {
    // 02:30 does not exist on 2026-03-08 in LA → shifted by the gap (Temporal 'compatible') → 03:30 PDT = 10:30Z
    expect(new Date(zonedTimeToEpochMs('2026-03-08', 150, 'America/Los_Angeles')).toISOString()).toBe('2026-03-08T10:30:00.000Z');
    // 01:30 happens twice on 2026-11-01 → first (PDT) = 08:30Z
    expect(new Date(zonedTimeToEpochMs('2026-11-01', 90, 'America/Los_Angeles')).toISOString()).toBe('2026-11-01T08:30:00.000Z');
  });
  it('keeps years 0000-0099 exact (review #7)', () => {
    expect(new Date(zonedTimeToEpochMs('0050-06-01', 0, 'UTC')).toISOString()).toBe('0050-06-01T00:00:00.000Z');
  });
  it('handles a zone whose midnight is skipped (Chile DST start)', () => {
    // America/Santiago springs forward at 00:00 → 01:00 on 2026-09-06
    expect(localDateInZone(startOfLocalDayUtc('2026-09-06', 'America/Santiago'), 'America/Santiago')).toBe('2026-09-06');
  });
  it('"today" depends only on the display zone', () => {
    const t = '2026-11-25T20:00:00.000Z';
    expect(localDateInZone(t, 'America/Los_Angeles')).toBe('2026-11-25');
    expect(localDateInZone(t, 'Asia/Shanghai')).toBe('2026-11-26');
  });
});

describe('money', () => {
  it('respects minor-unit exponents (USD→JPY, JPY→USD, KWD)', () => {
    expect(convertMinor(2000, 'USD', 'JPY', '150.25')).toBe(3005); // $20.00 → ¥3005
    expect(convertMinor(3000, 'JPY', 'USD', '0.0066')).toBe(1980); // ¥3000 → $19.80
    expect(convertMinor(1000, 'USD', 'KWD', '0.307')).toBe(3070); // $10 → 3.070 KWD
  });
  it('rounds half up exactly without float drift', () => {
    expect(convertMinor(1, 'USD', 'CNY', '0.5')).toBe(1);
    expect(convertMinor(1, 'USD', 'CNY', '0.4999')).toBe(0);
    expect(convertMinor(1999, 'USD', 'CNY', '7.1234')).toBe(14240); // 14239.6766 → 14240
  });
  it('selects the latest effective rate and never inverts', () => {
    const rates: FxRate[] = [
      { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.10', effectiveDate: '2026-01-01', source: 'manual' },
      { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.25', effectiveDate: '2026-11-01', source: 'manual' },
      { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '9.99', effectiveDate: '2027-01-01', source: 'manual' },
    ];
    expect(selectRate(rates, 'USD', 'CNY', '2026-11-25')?.rateDecimalStr).toBe('7.25');
    expect(selectRate(rates, 'USD', 'CNY', '2026-06-01')?.rateDecimalStr).toBe('7.10');
    expect(selectRate(rates, 'CNY', 'USD', '2026-11-25')).toBeNull();
    const r = convertTotals([{ currency: 'CNY', amountMinor: 1000 }], 'USD', rates, '2026-11-25');
    expect(r.complete).toBe(false);
    expect(r.convertedMinor).toBeNull();
  });
  it('parses and formats major units exactly', () => {
    expect(parseMajorToMinor('19.99', 'USD')).toBe(1999);
    expect(parseMajorToMinor('1,299.5', 'USD')).toBe(129950);
    expect(parseMajorToMinor('980', 'JPY')).toBe(980);
    expect(parseMajorToMinor('9.5', 'JPY')).toBeNull();
    expect(parseMajorToMinor('0.1.2', 'USD')).toBeNull();
    expect(minorToDecimalString(5, 'USD')).toBe('0.05');
    expect(minorToDecimalString(980, 'JPY')).toBe('980');
  });
});

describe('projection', () => {
  it('counts every weekly hit inside the inclusive 30-day window', () => {
    const s = sub({ id: 'w', nextRenewalLocalDate: '2026-11-25' });
    const p = projectUpcomingCharges({
      subscriptions: [s],
      terms: [term('w', { cycleUnit: 'week', amountMinor: 500 })],
      todayLocalDate: '2026-11-25',
    });
    expect(p.charges.map((c) => c.localDate)).toEqual(['2026-11-25', '2026-12-02', '2026-12-09', '2026-12-16', '2026-12-23']);
    expect(p.totals).toEqual([{ currency: 'USD', amountMinor: 2500 }]);
    expect(p.toLocalDate).toBe('2026-12-25');
  });
  it('includes the window end day, excludes non-billable subs and uses the term in force', () => {
    const subs = [
      sub({ id: 'edge', nextRenewalLocalDate: '2026-12-25' }),
      sub({ id: 'paused', status: 'paused' }),
      sub({ id: 'manual', autoRenew: false }),
      sub({ id: 'gone', decisionState: 'cancel_confirmed' }),
      sub({ id: 'deleted', deletedAtUtc: NOW }),
      sub({ id: 'price', nextRenewalLocalDate: '2026-12-10' }),
    ];
    const terms = [
      ...subs.map((s) => term(s.id)),
      term('price', { effectiveFromLocalDate: '2026-12-10', amountMinor: 2500 }),
    ];
    const p = projectUpcomingCharges({ subscriptions: subs, terms, todayLocalDate: '2026-11-25' });
    expect(p.charges.map((c) => [c.subscriptionId, c.amountMinor])).toEqual([
      ['price', 2500],
      ['edge', 2000],
    ]);
  });
  it('keeps currencies separate for honest display', () => {
    const subs = [sub({ id: 'a' }), sub({ id: 'b' })];
    const p = projectUpcomingCharges({
      subscriptions: subs,
      terms: [term('a'), term('b', { currency: 'EUR', amountMinor: 1500 })],
      todayLocalDate: '2026-11-25',
    });
    expect(p.totals).toEqual([
      { currency: 'EUR', amountMinor: 1500 },
      { currency: 'USD', amountMinor: 2000 },
    ]);
  });
});

describe('rollForwardSubscription', () => {
  it('moves a stale renewal forward and keeps the cancel-by lead time', () => {
    const s = sub({ id: 'r', anchorDay: 31, nextRenewalLocalDate: '2026-08-31', cancelByLocalDate: '2026-08-30' });
    const out = rollForwardSubscription(s, [term('r')], NOW);
    expect(out.nextRenewalLocalDate).toBe('2026-11-30');
    expect(out.cancelByLocalDate).toBe('2026-11-29');
  });
  it('leaves current or non-billable subscriptions untouched', () => {
    const s = sub({ id: 'r' });
    expect(rollForwardSubscription(s, [term('r')], NOW)).toBe(s);
    const p = sub({ id: 'p', status: 'paused', nextRenewalLocalDate: '2026-01-01' });
    expect(rollForwardSubscription(p, [term('p')], NOW)).toBe(p);
  });
  it('judges "past" in the billing zone, never the display zone (review #1)', () => {
    // 2026-11-25T17:00Z is 09:00 on 11-25 in Los Angeles but already 11-26 in Shanghai.
    const s = sub({ id: 'la', billingZone: 'America/Los_Angeles', anchorDay: 25, nextRenewalLocalDate: '2026-11-25' });
    expect(rollForwardSubscription(s, [term('la')], '2026-11-25T17:00:00.000Z')).toBe(s);
    expect(rollForwardSubscription(s, [term('la')], '2026-11-26T09:00:00.000Z').nextRenewalLocalDate).toBe('2026-12-25');
  });
  it('steps with the price version in force at each date (review #2)', () => {
    const s = sub({ id: 'y', anchorDay: 1, nextRenewalLocalDate: '2026-10-01' });
    const terms = [term('y'), term('y', { effectiveFromLocalDate: '2026-11-01', amountMinor: 20000, cycleUnit: 'year' })];
    // 10-01 (monthly) → 11-01 (yearly term now in force) → 2027-11-01
    expect(rollForwardSubscription(s, terms, NOW).nextRenewalLocalDate).toBe('2027-11-01');
  });
});

describe('decision queue', () => {
  it('puts overdue deadlines first, then known deadlines, then unknown by renewal', () => {
    const q = buildDecisionQueue(
      [
        sub({ id: 'unknown-late', nextRenewalLocalDate: '2026-12-20' }),
        sub({ id: 'known-late', cancelByLocalDate: '2026-12-15', nextRenewalLocalDate: '2026-12-16' }),
        sub({ id: 'overdue', cancelByLocalDate: '2026-11-20', nextRenewalLocalDate: '2026-11-27' }),
        sub({ id: 'unknown-soon', nextRenewalLocalDate: '2026-11-26' }),
        sub({ id: 'kept', decisionState: 'keep', cancelByLocalDate: '2026-11-28' }),
        sub({ id: 'paused', status: 'paused', cancelByLocalDate: '2026-11-26' }),
      ],
      '2026-11-25',
    );
    expect(q.map((e) => e.subscriptionId)).toEqual(['overdue', 'kept', 'known-late', 'unknown-soon', 'unknown-late']);
    expect(q[0]?.daysUntilCancelBy).toBe(-5);
    expect(countPendingDecisions(q)).toBe(4);
  });
});

describe('reminders', () => {
  const opts = { nowUtc: NOW, displayZone: 'Asia/Shanghai' };
  it('plans cancel-by and renewal reminders at 09:00 display time', () => {
    const r = planReminders([sub({ id: 's', cancelByLocalDate: '2026-11-30', nextRenewalLocalDate: '2026-12-01', remindOffsetsDays: [1] })], opts);
    expect(r.map((x) => [x.id, x.targetKind, x.fireAtUtc])).toEqual([
      ['s:2026-11-30:1', 'cancel_by', '2026-11-29T01:00:00.000Z'],
      ['s:2026-12-01:1', 'renewal', '2026-11-30T01:00:00.000Z'],
    ]);
  });
  it('generates nothing for cancel_confirmed / inactive and skips past fire times', () => {
    expect(planReminders([sub({ id: 'c', decisionState: 'cancel_confirmed' }), sub({ id: 'p', status: 'canceled' })], opts)).toEqual([]);
    const r = planReminders([sub({ id: 's', nextRenewalLocalDate: '2026-11-26', remindOffsetsDays: [3, 0] })], opts);
    expect(r.map((x) => x.offsetDays)).toEqual([0]);
  });
  it('dedupes same-day targets in favour of cancel-by', () => {
    const r = planReminders([sub({ id: 's', cancelByLocalDate: '2026-12-01', nextRenewalLocalDate: '2026-12-01', remindOffsetsDays: [1] })], opts);
    expect(r).toHaveLength(1);
    expect(r[0]?.targetKind).toBe('cancel_by');
  });
  it('reconciles revisions and cancels dropped reminders', () => {
    const s = sub({ id: 's', nextRenewalLocalDate: '2026-12-01', remindOffsetsDays: [1] });
    const first = planReminders([s], opts).map((r) => ({ ...r, status: 'scheduled' as const, systemId: 'sys-1' }));
    expect(reconcileReminders(first, planReminders([s], opts), NOW)).toEqual(first);
    const moved = planReminders([s], { ...opts, fireMinutesOfDay: 600 });
    const rec = reconcileReminders(first, moved, NOW);
    expect(rec[0]).toMatchObject({ desiredRevision: 2, status: 'pending', systemId: 'sys-1' });
    const dropped = reconcileReminders(first, [], NOW);
    expect(dropped[0]?.status).toBe('canceled');
  });
});

describe('widget snapshot', () => {
  const subs = [sub({ id: 'a', name: 'Claude', anchorDay: 27, nextRenewalLocalDate: '2026-11-27' }), sub({ id: 'b', name: 'Euro' })];
  const terms = [term('a'), term('b', { currency: 'EUR', amountMinor: 1500 })];
  const rates: FxRate[] = [{ baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.25', effectiveDate: '2026-01-01', source: 'manual' }];
  it('carries absolute dates, totals and partial conversion flag', () => {
    const w = buildWidgetSnapshot({ subscriptions: subs, terms, fxRates: rates, displayCurrency: 'CNY', displayZone: 'Asia/Shanghai', nowUtc: NOW, previousRev: 4 });
    expect(w.snapshotRev).toBe(5);
    expect(w.nextDueLocalDate).toBe('2026-11-27');
    expect(w.nextDueName).toBe('Claude');
    expect(w.convertedTotal).toEqual({ currency: 'CNY', amountMinor: 14500, complete: false });
    expect(w.pendingDecisionsCount).toBe(2);
    expect(w.stale).toBe(false);
    // Rich layouts get per-charge detail; a missing FX rate stays null, never 0.
    expect(w.upcomingCharges?.map((c) => [c.name, c.localDate, c.convertedMinor])).toEqual([
      ['Euro', '2026-12-01', null],
      ['Claude', '2026-11-27', 14500],
    ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
    expect(w.nextDecision).toEqual({ name: 'Claude', targetLocalDate: '2026-11-27', kind: 'renewal', daysLeft: 2 });
  });
  it('is stale after the display day rolls over or after 6h', () => {
    const w = { asOfUtc: '2026-11-25T15:00:00.000Z', displayZone: 'Asia/Shanghai' }; // 23:00 CST
    expect(isSnapshotStale(w, '2026-11-25T15:30:00.000Z')).toBe(false);
    expect(isSnapshotStale(w, '2026-11-25T16:01:00.000Z')).toBe(true); // 00:01 next day
    expect(isSnapshotStale({ ...w, asOfUtc: '2026-11-25T01:00:00.000Z' }, '2026-11-25T07:01:00.000Z')).toBe(true);
  });
});

describe('backup', () => {
  const s = sub({ id: 's', notes: 'key sk-ant-api03-abcdefghijklmnop please' });
  const source = {
    displayCurrency: 'CNY',
    displayZone: 'Asia/Shanghai',
    subscriptions: [{ ...s, apiKey: 'sk-should-not-leak-0123456789' } as Subscription],
    terms: [term('s')],
    fxRates: [] as FxRate[],
  };
  it('whitelists fields and redacts secret-like text on export', () => {
    const b = createBackup(source, NOW);
    const text = serializeBackup(b);
    expect(text).not.toContain('apiKey');
    expect(text).not.toContain('sk-ant-api03');
    expect(text).not.toContain('sk-should-not-leak');
    expect(b.subscriptions[0]?.notes).toContain('[已移除疑似密钥]');
  });
  it('round-trips through parseBackup', () => {
    const b = createBackup(source, NOW);
    const r = parseBackup(serializeBackup(b));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bundle).toEqual(b);
  });
  it('rejects wrong versions, bad JSON, invalid fields and dangling terms', () => {
    expect(parseBackup('{oops').ok).toBe(false);
    expect(parseBackup({ schemaVersion: 2 }).ok).toBe(false);
    const b = createBackup(source, NOW);
    const bad = parseBackup({ ...b, terms: [{ ...b.terms[0], amountMinor: 19.99 }] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]?.path).toBe('terms[0].amountMinor');
    expect(parseBackup({ ...b, terms: [{ ...b.terms[0], subscriptionId: 'nope' }] }).ok).toBe(false);
  });
  it('redacts common credential shapes', () => {
    expect(redactSecrets('ghp_0123456789abcdefghij0123')).toBe('[已移除疑似密钥]');
    expect(redactSecrets('key=sk-proj-abc123def456ghi789jkl')).toBe('key=[已移除疑似密钥]');
    expect(redactSecrets('plain note 2026')).toBe('plain note 2026');
  });
  it('leaves hyphenated prose alone (review #5)', () => {
    for (const t of ['desk-reservation-2026-11', 'task-management-workspace', 'risk-assessment-quarterly']) {
      expect(redactSecrets(t)).toBe(t);
    }
  });
  it('drops a cancel URL carrying a credential and rejects duplicate term ids (review #9)', () => {
    const b = createBackup({ ...source, subscriptions: [{ ...s, cancelActionUrl: 'https://example.com/cancel?key=sk-live-0123456789abcdefgh' }] }, NOW);
    expect(b.subscriptions[0]?.cancelActionUrl).toBeNull();
    const dup = parseBackup({ ...b, terms: [b.terms[0], b.terms[0]] });
    expect(dup.ok).toBe(false);
  });
});

describe('ids', () => {
  it('produces sortable RFC 9562 v7 ids', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a).toMatch(UUID_V7_RE);
    expect(a < b).toBe(true);
    expect(a.slice(0, 13)).toBe('018bcfe5-6800');
  });
});

describe('usage (V2 mock math)', () => {
  const ws = '2026-10-28T00:00:00.000Z';
  const we = '2026-11-25T00:00:00.000Z';
  const sources: SourceCoverage[] = [
    { sourceId: 'a', deviceLabel: 'A', lastSuccessAtUtc: we, coverageStartUtc: ws, coverageEndUtc: we, status: 'healthy', statusDetail: '' },
    { sourceId: 'b', deviceLabel: 'B', lastSuccessAtUtc: '2026-11-11T00:00:00.000Z', coverageStartUtc: ws, coverageEndUtc: '2026-11-11T00:00:00.000Z', status: 'sync_stalled', statusDetail: '' },
  ];
  const item = (over: Partial<UsageAllocationItem> & { id: string }): UsageAllocationItem => ({
    provider: 'anthropic',
    accountRef: 'acct-1',
    deviceLabels: ['A'],
    servedModel: 'm',
    inputUncached: 1000,
    cacheRead: 0,
    cacheWrite: 0,
    outputTokens: 500,
    reasoningTokens: 100,
    estimatedCostMicroUsd: 1_000_000,
    pricingStatus: 'priced',
    assignedSubscriptionId: 's',
    periodLabel: 'W1',
    ...over,
  });

  it('coverage averages observed share of the window', () => {
    expect(coverageRatio(sources, ws, we)).toBeCloseTo(0.75, 5);
  });
  it('never turns unpriced usage into zero and blocks verdicts on poor coverage', () => {
    const items = [item({ id: '1' }), item({ id: '2', estimatedCostMicroUsd: null, pricingStatus: 'unpriced' }), item({ id: '3', assignedSubscriptionId: null })];
    const sum = summarizeUsage({
      items,
      sources,
      subscriptions: [sub({ id: 's' })],
      terms: [term('s')],
      fxRates: [],
      windowStartUtc: ws,
      windowEndUtc: we,
      todayLocalDate: '2026-11-25',
    });
    expect(sum.unpricedItemCount).toBe(1);
    expect(sum.observedCostMicroUsd).toBe(2_000_000);
    expect(sum.unassignedItems.map((i) => i.id)).toEqual(['3']);
    const s = sum.perSubscription[0]!;
    expect(s.observedCostMicroUsd).toBe(1_000_000);
    expect(s.verdictAllowed).toBe(false);
    expect(s.verdictBlockers.length).toBeGreaterThanOrEqual(3);
    expect(s.periodFeeMicroUsd).toBeGreaterThan(18_000_000);
  });
  it('assigning an item moves its cost to the subscription', () => {
    const items = assignUsageItem([item({ id: '3', assignedSubscriptionId: null })], '3', 's');
    expect(items[0]?.assignedSubscriptionId).toBe('s');
  });
  it('handles token totals beyond 2^53 via decimal strings', () => {
    expect(formatTokenCount(9_007_199_254_740_993n)).toBe('9007.2T');
    expect(formatTokenCount(1_234_567n)).toBe('1.23M');
    expect(formatTokenCount(999n)).toBe('999');
  });
});
