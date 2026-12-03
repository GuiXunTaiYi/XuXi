import { describe, expect, it } from 'vitest';
import {
  alarmTrigger,
  buildWidgetSnapshot,
  isCredentialUrl,
  isSafeId,
  MAX_AMOUNT_MINOR,
  occurrencePaymentId,
  parseMajorToMinor,
  validateTerm,
  buildIcsCalendar,
  createBackup,
  dueReminders,
  escapeIcsText,
  findUnconfirmedCharges,
  foldIcsLine,
  parseBackup,
  planCalendarEvents,
  serializeBackup,
  summarizeMonthPayments,
  validatePayment,
  type FxRate,
  type PaymentEvent,
  type Subscription,
  type SubscriptionTerm,
} from '../src/index';

/** UTF-8 length without TextEncoder (core has no DOM/Node lib). */
const octets = (s: string) => [...s].reduce((n, ch) => n + (ch.codePointAt(0)! < 0x80 ? 1 : ch.codePointAt(0)! < 0x800 ? 2 : ch.codePointAt(0)! < 0x10000 ? 3 : 4), 0);

const NOW = '2026-11-25T04:00:00.000Z';
const TODAY = '2026-11-25';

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

function pay(over: Partial<PaymentEvent> & { id: string; paidLocalDate: string }): PaymentEvent {
  return { subscriptionId: 'a', amountMinor: 2000, currency: 'USD', billingOccurrence: null, note: '', createdAtUtc: NOW, ...over };
}

const rates: FxRate[] = [
  { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.12', effectiveDate: '2026-10-01', source: 'manual' },
  { baseCurrency: 'USD', quoteCurrency: 'CNY', rateDecimalStr: '7.25', effectiveDate: '2026-11-20', source: 'manual' },
];

describe('recorded payments', () => {
  it('sums only the current month, each payment at the rate in force on its day', () => {
    const s = summarizeMonthPayments({
      payments: [
        pay({ id: '1', paidLocalDate: '2026-10-31' }),
        pay({ id: '2', paidLocalDate: '2026-11-01' }), // 20.00 × 7.12 = 142.40
        pay({ id: '3', paidLocalDate: '2026-11-22' }), // 20.00 × 7.25 = 145.00
        pay({ id: '4', paidLocalDate: '2026-11-30', amountMinor: 9900, currency: 'CNY' }),
        pay({ id: '5', paidLocalDate: '2026-12-01' }),
      ],
      monthOf: TODAY,
      displayCurrency: 'CNY',
      fxRates: rates,
    });
    expect(s).toMatchObject({ fromLocalDate: '2026-11-01', toLocalDate: '2026-11-30', count: 3, complete: true, convertedMinor: 14240 + 14500 + 9900 });
    expect(s.originalTotals).toEqual([
      { currency: 'CNY', amountMinor: 9900 },
      { currency: 'USD', amountMinor: 4000 },
    ]);
  });

  it('never counts a payment without a rate as zero', () => {
    const s = summarizeMonthPayments({
      payments: [pay({ id: '1', paidLocalDate: '2026-11-05', currency: 'EUR', amountMinor: 1499 }), pay({ id: '2', paidLocalDate: '2026-11-05' })],
      monthOf: TODAY,
      displayCurrency: 'CNY',
      fxRates: rates,
    });
    expect(s.complete).toBe(false);
    expect(s.convertedMinor).toBeNull();
    expect(s.partialConvertedMinor).toBe(14240);
    expect(s.missingCurrencies).toEqual(['EUR']);
  });

  it('uses no rate that only became effective after the payment', () => {
    const s = summarizeMonthPayments({ payments: [pay({ id: '1', paidLocalDate: '2026-09-15' })], monthOf: '2026-09-30', displayCurrency: 'CNY', fxRates: rates });
    expect(s).toMatchObject({ count: 1, complete: false, missingCurrencies: ['USD'] });
  });

  it('handles December → January month bounds', () => {
    const s = summarizeMonthPayments({ payments: [pay({ id: '1', paidLocalDate: '2026-12-31', currency: 'CNY' })], monthOf: '2026-12-02', displayCurrency: 'CNY', fxRates: [] });
    expect(s).toMatchObject({ fromLocalDate: '2026-12-01', toLocalDate: '2026-12-31', count: 1, convertedMinor: 2000 });
  });

  it('validates untrusted payment records', () => {
    expect(validatePayment(pay({ id: '1', paidLocalDate: '2026-11-01' }))).toEqual([]);
    expect(validatePayment({ ...pay({ id: '1', paidLocalDate: '2026-11-01' }), amountMinor: 19.99 }).map((i) => i.path)).toEqual(['payment.amountMinor']);
    expect(validatePayment({ ...pay({ id: '1', paidLocalDate: '2026-02-30' }), currency: 'usd' }).length).toBe(2);
  });
});

describe('unconfirmed charges', () => {
  const weekly = sub({ id: 'w', nextRenewalLocalDate: '2026-11-29' });
  const weeklyTerms = [term('w', { cycleUnit: 'week', amountMinor: 900 })];

  it('lists renewals that passed in the lookback window without a record', () => {
    const list = findUnconfirmedCharges({ subscriptions: [weekly], terms: weeklyTerms, payments: [], todayLocalDate: TODAY });
    expect(list.map((c) => c.billingOccurrence)).toEqual(['2026-11-22', '2026-11-15']);
    expect(list[0]).toMatchObject({ subscriptionId: 'w', amountMinor: 900, currency: 'USD' });
  });

  it('drops occurrences that were paid or dismissed', () => {
    const list = findUnconfirmedCharges({
      subscriptions: [weekly],
      terms: weeklyTerms,
      payments: [pay({ id: 'p', subscriptionId: 'w', paidLocalDate: '2026-11-16', billingOccurrence: '2026-11-15' })],
      dismissed: ['w:2026-11-22'],
      todayLocalDate: TODAY,
    });
    expect(list).toEqual([]);
  });

  it('never asks about dates before the subscription was added, or about manual renewals', () => {
    const added = { ...weekly, createdAtUtc: '2026-11-18T10:00:00.000Z' };
    expect(findUnconfirmedCharges({ subscriptions: [added], terms: weeklyTerms, payments: [], todayLocalDate: TODAY }).map((c) => c.billingOccurrence)).toEqual(['2026-11-22']);
    expect(findUnconfirmedCharges({ subscriptions: [{ ...weekly, autoRenew: false }], terms: weeklyTerms, payments: [], todayLocalDate: TODAY })).toEqual([]);
  });

  it('walks back across a month-end clamp and prices each date by its own term', () => {
    const s = sub({ id: 'm', anchorDay: 31, nextRenewalLocalDate: '2026-12-31' }); // already rolled forward
    const terms = [term('m', { amountMinor: 2000 }), term('m', { effectiveFromLocalDate: '2026-11-01', amountMinor: 3000 })];
    const list = findUnconfirmedCharges({ subscriptions: [s], terms, payments: [], todayLocalDate: '2026-12-05', lookbackDays: 40 });
    expect(list.map((c) => [c.billingOccurrence, c.amountMinor])).toEqual([
      ['2026-11-30', 3000],
      ['2026-10-31', 2000],
    ]);
  });
});

describe('calendar export (.ics)', () => {
  it('escapes TEXT values', () => {
    expect(escapeIcsText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
  });

  it('folds at 75 octets without splitting a character', () => {
    const line = `SUMMARY:${'续费提醒'.repeat(12)}`;
    const folded = foldIcsLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(octets(p)).toBeLessThanOrEqual(75);
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join('')).toBe(line);
    expect(foldIcsLine('SHORT:ok')).toBe('SHORT:ok');
  });

  it('turns "N days before at 09:00" into a trigger relative to the all-day start', () => {
    expect(alarmTrigger(0, 540)).toBe('PT9H');
    expect(alarmTrigger(1, 540)).toBe('-PT15H');
    expect(alarmTrigger(3, 540)).toBe('-P2DT15H');
    expect(alarmTrigger(1, 0)).toBe('-P1D');
    expect(alarmTrigger(0, 570)).toBe('PT9H30M');
    expect(alarmTrigger(0, 0)).toBe('PT0M');
  });

  const s = sub({
    id: 's1',
    name: 'Claude Max',
    anchorDay: 31,
    nextRenewalLocalDate: '2026-11-30',
    cancelByLocalDate: '2026-11-29',
    cancelActionUrl: 'https://example.com/billing',
    notes: 'private note sk-ant-api03-abcdefghijklmnop1234',
  });
  const terms = [term('s1', { amountMinor: 10000 })];
  const base = { subscriptions: [s], terms, nowUtc: NOW, todayLocalDate: TODAY };

  it('lists the cancel-by date and month-end-clamped renewals, alarms only on the next one', () => {
    const events = planCalendarEvents({ ...base, horizonDays: 130 });
    expect(events.map((e) => [e.kind, e.localDate])).toEqual([
      ['cancel_by', '2026-11-29'],
      ['renewal', '2026-11-30'],
      ['renewal', '2026-12-31'],
      ['renewal', '2027-01-31'],
      ['renewal', '2027-02-28'],
      ['renewal', '2027-03-31'],
    ]);
    expect(events[0]!.alarmOffsetsDays).toEqual([3, 1]);
    expect(events[1]!.alarmOffsetsDays).toEqual([3, 1]);
    expect(events[2]!.alarmOffsetsDays).toEqual([]);
    expect(events[1]!.summary).toBe('Claude Max 续费 USD 100.00');
  });

  it('follows the reminder rules: keep has no cancel-by event, cancel_confirmed has nothing', () => {
    expect(planCalendarEvents({ ...base, subscriptions: [{ ...s, decisionState: 'keep' }] }).some((e) => e.kind === 'cancel_by')).toBe(false);
    expect(planCalendarEvents({ ...base, subscriptions: [{ ...s, decisionState: 'cancel_confirmed' }] })).toEqual([]);
    expect(planCalendarEvents({ ...base, subscriptions: [{ ...s, status: 'paused' }] })).toEqual([]);
  });

  it('writes a valid calendar with no notes or credentials in it', () => {
    const ics = buildIcsCalendar({
      ...base,
      subscriptions: [{ ...s, name: 'Team ghp_abcdefghijklmnopqrstuvwx1234', cancelActionUrl: 'https://example.com/?key=sk-proj-abcdefghijklmnop1234' }],
      horizonDays: 40,
    });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.split('\r\n').every((l) => octets(l) <= 75)).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/); // CRLF only
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(3);
    expect((ics.match(/BEGIN:VALARM/g) ?? []).length).toBe(4);
    expect(ics).toContain('DTSTART;VALUE=DATE:20261130');
    expect(ics).toContain('DTEND;VALUE=DATE:20261201');
    expect(ics).toContain('TRIGGER:-P2DT15H');
    expect(ics).toContain('UID:s1-renewal-20261130@subpulse');
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).not.toContain('ghp_');
    expect(unfolded).not.toContain('sk-');
    expect(unfolded).not.toContain('private note');
  });
});

describe('due reminders', () => {
  const s = sub({ id: 'r', nextRenewalLocalDate: '2026-11-28', remindOffsetsDays: [3, 1] });

  it('finds reminders that fired since the last check, including while the app was closed', () => {
    // 3 days before 11-28 at 09:00 Shanghai = 2026-11-25T01:00Z.
    const due = dueReminders([s], { fromUtc: '2026-11-24T20:00:00.000Z', toUtc: NOW, displayZone: 'Asia/Shanghai' });
    expect(due.map((r) => [r.offsetDays, r.fireAtUtc])).toEqual([[3, '2026-11-25T01:00:00.000Z']]);
  });

  it('delivers nothing twice', () => {
    expect(dueReminders([s], { fromUtc: NOW, toUtc: '2026-11-25T10:00:00.000Z', displayZone: 'Asia/Shanghai' })).toEqual([]);
  });
});

describe('backup with payments', () => {
  const s = sub({ id: 'a' });
  const source = { displayCurrency: 'CNY', displayZone: 'Asia/Shanghai', subscriptions: [s], terms: [term('a')], fxRates: rates };

  it('round-trips payments and strips credentials from their notes', () => {
    const bundle = createBackup({ ...source, payments: [pay({ id: 'p1', paidLocalDate: '2026-11-02', note: 'card ok, key sk-ant-api03-abcdefghijklmnop1234' })] }, NOW);
    const text = serializeBackup(bundle);
    expect(text).not.toContain('sk-ant');
    const parsed = parseBackup(text);
    expect(parsed.ok && parsed.bundle.payments).toEqual([expect.objectContaining({ id: 'p1', amountMinor: 2000, note: 'card ok, key [已移除疑似密钥]' })]);
  });

  it('accepts older backups without a payments field', () => {
    const { payments: _omit, ...old } = createBackup(source, NOW);
    const parsed = parseBackup(JSON.stringify(old));
    expect(parsed.ok && parsed.bundle.payments).toEqual([]);
  });

  it('rejects payments that are malformed or point at a missing subscription', () => {
    const bundle = createBackup(source, NOW);
    const orphan = parseBackup({ ...bundle, payments: [pay({ id: 'p', subscriptionId: 'ghost', paidLocalDate: '2026-11-02' })] });
    expect(orphan.ok).toBe(false);
    if (!orphan.ok) expect(orphan.errors[0]?.message).toMatch(/不存在的订阅/);
    expect(parseBackup({ ...bundle, payments: {} }).ok).toBe(false);
    expect(parseBackup({ ...bundle, payments: [{ ...pay({ id: 'p', paidLocalDate: '2026-11-02' }), amountMinor: -1 }] }).ok).toBe(false);
  });
});

describe('review fixes', () => {
  it('treats links with user:pass@ or token-like query keys as credentials', () => {
    expect(isCredentialUrl('https://user:hunter2@billing.example.com/cancel')).toBe(true);
    expect(isCredentialUrl('https://example.com/cancel?token=abc123')).toBe(true);
    expect(isCredentialUrl('https://example.com/cancel?plan=pro&api_key=x')).toBe(true);
    expect(isCredentialUrl('https://chatgpt.com/#settings/Account')).toBe(false);
    expect(isCredentialUrl('https://claude.ai/settings/billing?tab=plan')).toBe(false);
  });

  it('drops credential links from backups (export and import) and from the calendar', () => {
    const leaky = sub({ id: 'a', cancelActionUrl: 'https://me:s3cretpass@billing.example.com/x' });
    const source = { displayCurrency: 'CNY', displayZone: 'UTC', subscriptions: [leaky], terms: [term('a')], fxRates: [] };
    expect(serializeBackup(createBackup(source, NOW))).not.toContain('s3cretpass');
    const parsed = parseBackup(JSON.stringify({ ...createBackup(source, NOW), subscriptions: [leaky] }));
    expect(parsed.ok && parsed.bundle.subscriptions[0]?.cancelActionUrl).toBeNull();
    expect(parsed.ok && parsed.warnings.length).toBe(1);
    const ics = buildIcsCalendar({ subscriptions: [{ ...leaky, cancelByLocalDate: '2026-11-30' }], terms: [term('a')], nowUtc: NOW, todayLocalDate: TODAY });
    expect(ics).not.toContain('s3cretpass');
  });

  it('rejects ids that could break exports, and amounts beyond the cap', () => {
    expect(isSafeId('0193a000-0000-7000-8000-00000000c1a0')).toBe(true);
    expect(isSafeId(occurrencePaymentId('0193a000-0000-7000-8000-00000000c1a0', '2026-11-01'))).toBe(true);
    expect(isSafeId('a\r\nX-INJECTED:1')).toBe(false);
    const bundle = createBackup({ displayCurrency: 'CNY', displayZone: 'UTC', subscriptions: [sub({ id: 'a' })], terms: [term('a')], fxRates: [] }, NOW);
    expect(parseBackup({ ...bundle, subscriptions: [{ ...bundle.subscriptions[0], id: 'a\nb' }] }).ok).toBe(false);
    expect(validateTerm(term('a', { amountMinor: MAX_AMOUNT_MINOR }))).toEqual([]);
    expect(validateTerm(term('a', { amountMinor: MAX_AMOUNT_MINOR + 1 })).map((i) => i.path)).toEqual(['term.amountMinor']);
    expect(validatePayment(pay({ id: 'p', paidLocalDate: '2026-11-01', amountMinor: Number.MAX_SAFE_INTEGER }))).toHaveLength(1);
    expect(parseMajorToMinor('10000000000.00', 'USD')).toBe(MAX_AMOUNT_MINOR);
    expect(parseMajorToMinor('10000000000.01', 'USD')).toBeNull();
  });

  it('lists only the payments without a rate as unconverted (no double counting)', () => {
    const eurUsd: FxRate[] = [{ baseCurrency: 'EUR', quoteCurrency: 'USD', rateDecimalStr: '1.10', effectiveDate: '2026-11-10', source: 'manual' }];
    const s = summarizeMonthPayments({
      payments: [pay({ id: '1', paidLocalDate: '2026-11-01', currency: 'EUR', amountMinor: 1000 }), pay({ id: '2', paidLocalDate: '2026-11-15', currency: 'EUR', amountMinor: 1000 })],
      monthOf: TODAY,
      displayCurrency: 'USD',
      fxRates: eurUsd,
    });
    expect(s.partialConvertedMinor).toBe(1100);
    expect(s.unconvertedTotals).toEqual([{ currency: 'EUR', amountMinor: 1000 }]);
    expect(s.originalTotals).toEqual([{ currency: 'EUR', amountMinor: 2000 }]);
  });

  it('strips control characters and every newline form from .ics text', () => {
    expect(escapeIcsText('a\rb\r\nc\nd\u0007e')).toBe('a\\nb\\nc\\nde');
  });

  it('judges "already over" in the billing zone, and alarms the first renewal it emits', () => {
    // 12:00Z: already 11-26 in Kiritimati (display), still 11-25 in Pago Pago (billing).
    const s = sub({ id: 'z', billingZone: 'Pacific/Pago_Pago', anchorDay: 25, nextRenewalLocalDate: '2026-11-25', remindOffsetsDays: [0] });
    const events = planCalendarEvents({ subscriptions: [s], terms: [term('z')], nowUtc: '2026-11-25T12:00:00.000Z', todayLocalDate: '2026-11-26', horizonDays: 40 });
    expect(events.map((e) => [e.localDate, e.alarmOffsetsDays])).toEqual([
      ['2026-11-25', [0]],
      ['2026-12-25', []],
    ]);
  });

  it('widget aggregates cover the whole window, not just the capped list', () => {
    const daily = sub({ id: 'd', name: 'Daily', nextRenewalLocalDate: TODAY });
    const snap = buildWidgetSnapshot({ subscriptions: [daily], terms: [term('d', { amountMinor: 100, cycleUnit: 'day' })], fxRates: [], displayCurrency: 'USD', displayZone: 'UTC', nowUtc: NOW });
    expect(snap.upcomingCharges).toHaveLength(16);
    expect(snap.convertedTotal?.amountMinor).toBe(3100);
    expect(snap.composition).toEqual([{ name: 'Daily', convertedMinor: 3100 }]);
    expect(snap.missingCurrencies).toEqual([]);
  });
});
