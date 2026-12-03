import { act, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mountStore, readStored, setLayout, sleep, writeStored } from '../test/helpers';
import { SAMPLE_IDS } from './sample';
import { layoutsSummary, sanitizeLayouts, type PersistedState } from './state';
import { initialState } from './store';

const sub = (s: PersistedState | undefined, id: string) => s?.data.subscriptions.find((x) => x.id === id);

describe('store persistence', () => {
  it('starts from sample data and saves only after a user change', async () => {
    // A gateway that never answers: its answers are saved too (for the widgets), which is not what this is about.
    const tab = await mountStore(undefined, () => new Promise(() => undefined));
    expect(tab.get().data.subscriptions.length).toBeGreaterThan(5);
    await sleep(350);
    // Re-derivations on load are not user changes: nothing written yet.
    expect(await readStored()).toBeUndefined();

    act(() => tab.get().updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((x) => (x.id === SAMPLE_IDS.cursorPro ? { ...x, decisionState: 'keep' } : x)) })));
    await waitFor(async () => expect((await readStored())?.rev).toBe(1));
    expect(sub(await readStored(), SAMPLE_IDS.cursorPro)?.decisionState).toBe('keep');
  });

  it('saves each quota answer for the widget snapshots', async () => {
    const tab = await mountStore();
    await waitFor(async () => expect((await readStored())?.data.quotaReadings?.readings.length).toBeGreaterThan(0));
    expect(tab.get().data.quotaReadings?.scenarioId).toBe('normal');
    expect(tab.get().data.widgetSnapshot?.quotas?.length).toBeGreaterThan(0);
  });

  it('refuses to save over stored widget data it cannot read, but takes a save from before request times', async () => {
    const base = { version: 1, settings: { displayCurrency: 'CNY', displayZone: 'Asia/Shanghai' }, data: { subscriptions: [], terms: [] } };
    for (const bad of [{ widgetSnapshots: [] }, { quotaReadings: { scenarioId: 'normal', readings: 'x' } }, { quotaReadings: 'x' }]) {
      await writeStored({ ...base, data: { ...base.data, ...bad } });
      const tab = await mountStore();
      expect(tab.get().storageIssue).toMatch(/无法识别/);
      tab.unmount();
    }
    await writeStored({ ...base, settings: { ...base.settings, widgets: 'x' } });
    const odd = await mountStore();
    expect(odd.get().storageIssue).toMatch(/无法识别/);
    odd.unmount();

    await writeStored({ ...base, data: { ...base.data, quotaReadings: { scenarioId: 'normal', readings: [] } } });
    const old = await mountStore(undefined, () => new Promise(() => undefined));
    expect(old.get().storageIssue).toBeNull();
    expect(old.get().data.quotaReadings?.requestedAtMs).toBe(0);
  });

  it('restores saved data on the next launch', async () => {
    const first = await mountStore();
    act(() => first.get().updateSettings({ displayCurrency: 'USD' }));
    await waitFor(async () => expect((await readStored())?.rev).toBe(1));
    first.unmount();

    const second = await mountStore();
    expect(second.get().settings.displayCurrency).toBe('USD');
  });

  it('never overwrites stored data it could not read', async () => {
    await writeStored({ version: 9, data: 'from a newer app version' });
    const tab = await mountStore();
    expect(tab.get().storageIssue).toMatch(/无法识别/);
    act(() => tab.get().updateSettings({ displayCurrency: 'EUR' }));
    await sleep(450);
    expect(await readStored()).toEqual({ version: 9, data: 'from a newer app version' });
  });

  it('treats a present but unreadable field as unreadable data, not as empty', async () => {
    const first = await mountStore();
    act(() => first.get().updateSettings({ displayCurrency: 'USD' }));
    await waitFor(async () => expect((await readStored())?.rev).toBe(1));
    first.unmount();
    const stored = (await readStored())!;
    const damaged = { ...stored, data: { ...stored.data, payments: 'not a list' } };
    await writeStored(damaged);

    const tab = await mountStore();
    expect(tab.get().storageIssue).toMatch(/无法识别/);
    act(() => tab.get().updateSettings({ theme: 'dark' }));
    await sleep(450);
    expect(await readStored()).toEqual(damaged);
  });

  it('rebases unsaved edits onto a newer save from another tab', async () => {
    const tab = await mountStore();
    act(() => tab.get().updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((x) => (x.id === SAMPLE_IDS.cursorPro ? { ...x, decisionState: 'keep' } : x)) })));
    await waitFor(async () => expect((await readStored())?.rev).toBe(1));

    // "Another tab" saves rev 2 directly (no broadcast reaches this tab).
    const stored = (await readStored())!;
    await writeStored({
      ...stored,
      rev: 2,
      data: { ...stored.data, subscriptions: stored.data.subscriptions.map((x) => (x.id === SAMPLE_IDS.chatgptPlus ? { ...x, notes: 'edited elsewhere' } : x)) },
    });

    // This tab edits something else, still based on rev 1.
    act(() => tab.get().updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((x) => (x.id === SAMPLE_IDS.claudeMax ? { ...x, decisionState: 'cancel_planned' } : x)) })));
    await waitFor(async () => expect((await readStored())?.rev).toBe(3));

    const final = await readStored();
    expect(sub(final, SAMPLE_IDS.cursorPro)?.decisionState).toBe('keep');
    expect(sub(final, SAMPLE_IDS.chatgptPlus)?.notes).toBe('edited elsewhere');
    expect(sub(final, SAMPLE_IDS.claudeMax)?.decisionState).toBe('cancel_planned');
    // The tab's own view now includes the other tab's edit too.
    expect(tab.get().data.subscriptions.find((x) => x.id === SAMPLE_IDS.chatgptPlus)?.notes).toBe('edited elsewhere');
  });

  it('keeps two open tabs in sync', async () => {
    const a = await mountStore();
    const b = await mountStore();
    act(() => a.get().updateData((d) => ({ ...d, subscriptions: d.subscriptions.map((x) => (x.id === SAMPLE_IDS.gemini ? { ...x, decisionState: 'undecided' } : x)) })));
    await waitFor(() => expect(b.get().data.subscriptions.find((x) => x.id === SAMPLE_IDS.gemini)?.decisionState).toBe('undecided'));

    act(() => b.get().updateSettings({ displayCurrency: 'JPY' }));
    await waitFor(() => expect(a.get().settings.displayCurrency).toBe('JPY'));
    const final = await readStored();
    expect(final?.settings.displayCurrency).toBe('JPY');
    expect(sub(final, SAMPLE_IDS.gemini)?.decisionState).toBe('undecided');
  });

  it('changing the display zone never rewrites billing dates', async () => {
    const tab = await mountStore();
    const before = tab.get().data.subscriptions.map((x) => [x.id, x.nextRenewalLocalDate, x.billingZone]);
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata']) {
      act(() => tab.get().updateSettings({ displayZone: zone }));
      expect(tab.get().data.subscriptions.map((x) => [x.id, x.nextRenewalLocalDate, x.billingZone])).toEqual(before);
    }
  });
});

describe('显示样式 per page', () => {
  const legacy = (quotaLayout: unknown) => {
    // A save from before pages could differ: one `quotaLayout`, no `layouts`.
    const saved = initialState(Date.now());
    const { layouts: _drop, ...settings } = saved.settings;
    return { ...saved, settings: { ...settings, quotaLayout } };
  };

  it('an old save with one quotaLayout opens with that layout on all four pages', async () => {
    await writeStored(legacy('cards'));
    const tab = await mountStore();
    expect(tab.get().settings.layouts).toEqual({ today: 'cards', subs: 'cards', usage: 'cards', widgets: 'cards' });
    expect('quotaLayout' in tab.get().settings).toBe(false);
  });

  it('an old bars save, or one with no layout at all, opens on bars everywhere', async () => {
    await writeStored(legacy('bars'));
    expect((await mountStore()).get().settings.layouts).toEqual({ today: 'bars', subs: 'bars', usage: 'bars', widgets: 'bars' });
    expect(sanitizeLayouts(undefined, undefined)).toEqual({ today: 'bars', subs: 'bars', usage: 'bars', widgets: 'bars' });
  });

  it('keeps each readable page, and fills the rest from the old value', () => {
    expect(sanitizeLayouts({ subs: 'cards', today: 'grid', usage: 7 }, 'cards')).toEqual({ today: 'cards', subs: 'cards', usage: 'cards', widgets: 'cards' });
    expect(sanitizeLayouts({ subs: 'cards', usage: 'bars' })).toEqual({ today: 'bars', subs: 'cards', usage: 'bars', widgets: 'bars' });
    expect(sanitizeLayouts(['cards'], 'cards')).toEqual({ today: 'cards', subs: 'cards', usage: 'cards', widgets: 'cards' });
  });

  it('one page changes on its own, is saved, and the old field is not written back', async () => {
    await writeStored(legacy('cards'));
    const tab = await mountStore();
    setLayout(tab, 'usage', 'bars');
    expect(tab.get().settings.layouts).toEqual({ today: 'cards', subs: 'cards', usage: 'bars', widgets: 'cards' });
    expect(layoutsSummary(tab.get().settings.layouts)).toBe('mixed');
    await waitFor(async () => expect((await readStored())?.settings.layouts.usage).toBe('bars'));
    expect('quotaLayout' in (await readStored())!.settings).toBe(false);
  });

  it('summarises all-bars, all-cards and mixed', () => {
    expect(layoutsSummary({ today: 'bars', subs: 'bars', usage: 'bars', widgets: 'bars' })).toBe('bars');
    expect(layoutsSummary({ today: 'cards', subs: 'cards', usage: 'cards', widgets: 'cards' })).toBe('cards');
    expect(layoutsSummary({ today: 'bars', subs: 'cards', usage: 'bars', widgets: 'bars' })).toBe('mixed');
  });
});
