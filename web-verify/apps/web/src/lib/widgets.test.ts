import { describe, expect, it } from 'vitest';
import { SAMPLE_IDS } from './sample';
import { initialState } from './store';
import { defaultWidgets, deriveWidgetSnapshots, sanitizeWidgets, snapshotInputsKey, snapshotOf } from './widgets';

describe('widget list', () => {
  it('starts from the one design chosen before there could be several', () => {
    expect(defaultWidgets().map((w) => [w.style, w.size])).toEqual([
      ['countdown', 'small'],
      ['quota', 'small'],
      ['timeline', 'medium'],
    ]);
    expect(defaultWidgets('ledger').map((w) => w.style)).toEqual(['ledger', 'quota', 'timeline']);
    // No design twice.
    expect(defaultWidgets('quota').map((w) => w.style)).toEqual(['quota', 'countdown', 'timeline']);
    expect(defaultWidgets('timeline').map((w) => w.style)).toEqual(['timeline', 'quota', 'calendar']);
    expect(defaultWidgets('nonsense')[0]!.style).toBe('countdown');
  });

  it('drops what it cannot read and keeps the rest in order; a damaged pick never widens to all', () => {
    const ok = { id: 'a', style: 'ledger', size: 'medium', subscriptionIds: null };
    const out = sanitizeWidgets([
      ok,
      null,
      { id: 'b', style: 'pie', size: 'small', subscriptionIds: null },
      { id: 'c', style: 'quota', size: 'huge', subscriptionIds: null },
      { id: 'a', style: 'quota', size: 'small', subscriptionIds: null }, // duplicate id
      { id: 'd', style: 'quota', size: 'compact', subscriptionIds: ['x', 'x', 3, 'y'] },
      { id: 'e', style: 'calendar', size: 'small', subscriptionIds: [] },
      { id: 'f', style: 'calendar', size: 'small', subscriptionIds: [3, ''] },
      { id: 'g', style: 'calendar', size: 'small', subscriptionIds: 'x' },
      { id: 'h', style: 'calendar', size: 'small' },
    ]);
    expect(out).toEqual([ok, { id: 'd', style: 'quota', size: 'compact', subscriptionIds: ['x', 'y'] }]);
  });

  it('keeps an emptied home screen empty, and holds at most eight', () => {
    expect(sanitizeWidgets([])).toEqual([]);
    expect(sanitizeWidgets(undefined, 'calendar')[0]!.style).toBe('calendar');
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, style: 'summary', size: 'small', subscriptionIds: null }));
    expect(sanitizeWidgets(many)).toHaveLength(8);
  });
});

describe('widget snapshots', () => {
  it('depend on which widgets count which subscriptions, not on order, design or size', () => {
    const a = { id: 'a', style: 'ledger' as const, size: 'small' as const, subscriptionIds: ['x', 'y'] };
    const b = { id: 'b', style: 'quota' as const, size: 'medium' as const, subscriptionIds: null };
    const c = { id: 'c', style: 'calendar' as const, size: 'compact' as const, subscriptionIds: ['z'] };
    expect(snapshotInputsKey([a, b, c])).toBe(snapshotInputsKey([c, { ...a, style: 'summary', size: 'medium' }, b]));
    expect(snapshotInputsKey([a, c])).toBe(snapshotInputsKey([a, b, c])); // b counts everything: the shared snapshot
    expect(snapshotInputsKey([a, b])).not.toBe(snapshotInputsKey([a, b, c]));
    expect(snapshotInputsKey([{ ...a, subscriptionIds: ['x'] }, c])).not.toBe(snapshotInputsKey([a, c]));
  });

  const nowMs = Date.parse('2026-11-25T04:00:00Z');

  it('a widget that counts some subscriptions gets a snapshot of only those', () => {
    const base = initialState(nowMs, { displayZone: 'Asia/Shanghai' });
    const only = { id: 'mine', style: 'countdown' as const, size: 'small' as const, subscriptionIds: [SAMPLE_IDS.claudeMax] };
    const s = { ...base, settings: { ...base.settings, widgets: [...base.settings.widgets, only] } };
    const derived = deriveWidgetSnapshots(s, nowMs);
    const data = { ...s.data, ...derived };
    const mine = snapshotOf(data, only)!;
    expect(mine.upcomingCharges?.length).toBeGreaterThan(0);
    expect(new Set(mine.upcomingCharges?.map((c) => c.name))).toEqual(new Set(['Claude Max']));
    expect(new Set(derived.widgetSnapshot!.upcomingCharges?.map((c) => c.name)).size).toBeGreaterThan(1);
    // Widgets that count everything share one snapshot; none of their own.
    expect(Object.keys(derived.widgetSnapshots)).toEqual(['mine']);
    expect(snapshotOf(data, s.settings.widgets[0]!)).toBe(derived.widgetSnapshot);
  });

  it('never shows the shared snapshot for a widget whose own one is missing', () => {
    const base = initialState(nowMs);
    const only = { id: 'mine', style: 'ledger' as const, size: 'small' as const, subscriptionIds: ['x'] };
    expect(snapshotOf({ ...base.data, widgetSnapshot: deriveWidgetSnapshots(base, nowMs).widgetSnapshot }, only)).toBeNull();
  });

  it('has plan limits only once the gateway has answered, and only for the scenario on screen', () => {
    const base = initialState(nowMs);
    expect(deriveWidgetSnapshots(base, nowMs).widgetSnapshot!.quotas).toBeUndefined();
    const reading = { subscriptionId: SAMPLE_IDS.claudeMax, window: 'weekly' as const, remainingFraction: 0.5, windowStartUtc: '2026-11-22T04:00:00Z', resetAtUtc: '2026-11-29T04:00:00Z', observedAtUtc: '2026-11-25T03:59:00Z' };
    const fed = { ...base, data: { ...base.data, quotaReadings: { scenarioId: 'normal' as const, readings: [reading], requestedAtMs: nowMs } } };
    expect(deriveWidgetSnapshots(fed, nowMs).widgetSnapshot!.quotas?.map((q) => [q.name, q.remainingFraction])).toEqual([['Claude Max', 0.5]]);
    const other = { ...fed, data: { ...fed.data, usage: { ...fed.data.usage, scenarioId: 'stalled' as const } } };
    expect(deriveWidgetSnapshots(other, nowMs).widgetSnapshot!.quotas).toBeUndefined();
  });
});
