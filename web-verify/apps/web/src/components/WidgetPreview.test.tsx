import type { WidgetSnapshot } from '@subpulse/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setSeasonPreview } from './HeaderArt';
import { CountdownCompact, CountdownMedium, CountdownSmall, LedgerMedium, QuotaCompact, QuotaMedium, QuotaSmall, WIDGET_STYLES, WidgetMedium, WidgetSmall, WidgetView, widgetSpeech } from './WidgetPreview';

const snap = (over: Partial<WidgetSnapshot> = {}): WidgetSnapshot => ({
  snapshotRev: 1,
  asOfUtc: '2026-07-15T12:00:00Z',
  displayZone: 'America/New_York',
  nextDueLocalDate: '2026-07-20',
  nextDueName: 'Claude Max',
  upcoming30dTotals: [{ currency: 'USD', amountMinor: 10000 }],
  convertedTotal: { currency: 'USD', amountMinor: 10000, complete: true },
  pendingDecisionsCount: 1,
  stale: false,
  nextDecision: { name: 'Cursor Pro', targetLocalDate: '2026-07-18', kind: 'cancel_by', daysLeft: 3 },
  composition: [{ name: 'Claude Max', convertedMinor: 10000 }],
  ...over,
});

const sketchOf = (c: HTMLElement) => c.querySelector('[data-sketch]');

describe('widget season sketch', () => {
  afterEach(() => {
    cleanup();
    setSeasonPreview(null);
  });

  it('takes the season from the snapshot date and zone, not from today', () => {
    for (const W of [WidgetSmall, WidgetMedium, CountdownMedium]) {
      expect(sketchOf(render(<W snapshot={snap()} />).container)?.getAttribute('data-sketch')).toBe('summer');
      expect(sketchOf(render(<W snapshot={snap({ displayZone: 'Australia/Sydney' })} />).container)?.getAttribute('data-sketch')).toBe('winter');
      cleanup();
    }
  });

  it('is grey only, decorative, and dims with stale data', () => {
    const fresh = sketchOf(render(<CountdownMedium snapshot={snap()} />).container)!;
    expect(fresh.getAttribute('aria-hidden')).toBe('true');
    expect(fresh.innerHTML).not.toContain('--sp-summer-accent');
    expect(fresh.getAttribute('class')).toContain('opacity-35');
    const stale = sketchOf(render(<CountdownMedium snapshot={snap({ stale: true })} />).container)!;
    expect(stale.getAttribute('class')).toContain('opacity-15');
  });

  it('follows a season preview, and stays out of the dense layouts', () => {
    setSeasonPreview('autumn');
    expect(sketchOf(render(<WidgetMedium snapshot={snap()} />).container)?.getAttribute('data-sketch')).toBe('autumn');
    expect(sketchOf(render(<LedgerMedium snapshot={snap()} />).container)).toBeNull();
  });
});

describe('countdown widget: next renewal', () => {
  afterEach(cleanup);
  const charges = [
    { localDate: '2026-07-18', name: 'Cursor Pro', amountMinor: 2000, currency: 'USD', convertedMinor: 2000 },
    { localDate: '2026-07-18', name: 'Le Chat Pro', amountMinor: 1499, currency: 'EUR', convertedMinor: null },
    { localDate: '2026-07-22', name: 'Claude Max', amountMinor: 10000, currency: 'USD', convertedMinor: 10000 },
    { localDate: '2026-07-30', name: 'ChatGPT Plus', amountMinor: 2000, currency: 'USD', convertedMinor: 2000 },
  ];

  it('counts down to the first charge, with its amount in its own currency, and lists the next two', () => {
    render(<CountdownMedium snapshot={snap({ upcomingCharges: charges })} />);
    const w = screen.getByRole('img', { name: /续费倒计时（2×4/ });
    expect(within(w).getByText('下一次续费')).toBeTruthy();
    expect(within(w).getByText('Cursor Pro')).toBeTruthy();
    expect(within(w).getByText('3')).toBeTruthy(); // 07-15 → 07-18
    expect(within(w).getByText(/7月18日 · \$20/)).toBeTruthy();
    const after = within(w).getByRole('list', { name: '之后的扣款' });
    expect(within(after).getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringMatching(/Le Chat Pro.*€14\.99/), expect.stringMatching(/Claude Max.*\$100/)]);
    // The decision queue no longer drives this widget.
    expect(w.textContent).not.toContain('取消');
  });

  it('says 今天 on the day, flags same-day charges where there is no list, and has an honest empty state', () => {
    render(<CountdownSmall snapshot={snap({ asOfUtc: '2026-07-18T14:00:00Z', upcomingCharges: charges })} />);
    const small = screen.getByRole('img', { name: /2×2/ });
    expect(within(small).getByText('今天')).toBeTruthy();
    expect(within(small).getByText('等 2 笔')).toBeTruthy();
    cleanup();
    render(<CountdownCompact snapshot={snap({ upcomingCharges: [], nextDueLocalDate: null, nextDueName: null })} />);
    expect(screen.getByRole('img', { name: /2×1/ }).textContent).toContain('30 天内无续费');
  });
});

describe('widgets in words', () => {
  afterEach(cleanup);
  const charges = [
    { localDate: '2026-07-18', name: 'Cursor Pro', amountMinor: 2000, currency: 'USD', convertedMinor: 2000 },
    { localDate: '2026-07-18', name: 'Le Chat Pro', amountMinor: 1499, currency: 'EUR', convertedMinor: null },
    { localDate: '2026-07-22', name: 'Claude Max', amountMinor: 10000, currency: 'USD', convertedMinor: 10000 },
    { localDate: '2026-07-30', name: 'ChatGPT Plus', amountMinor: 2000, currency: 'USD', convertedMinor: 2000 },
  ];
  const s = snap({
    upcomingCharges: charges,
    upcoming30dTotals: [
      { currency: 'USD', amountMinor: 14000 },
      { currency: 'EUR', amountMinor: 1499 },
    ],
    convertedTotal: { currency: 'USD', amountMinor: 14000, complete: false },
    missingCurrencies: ['EUR'],
    composition: [
      { name: 'Claude Max', convertedMinor: 10000 },
      { name: 'Cursor Pro', convertedMinor: 2000 },
      { name: 'ChatGPT Plus', convertedMinor: 2000 },
    ],
    quotas: [
      { name: 'ChatGPT Plus', window: 'weekly', remainingFraction: 0.18, state: 'runs_out', resetAtUtc: '2026-07-19T00:00:00Z', runsOutAtUtc: '2026-07-17T15:00:00Z' },
      { name: 'Claude Max', window: 'five_hour', remainingFraction: null, state: 'unknown', resetAtUtc: '2026-07-15T14:00:00Z', runsOutAtUtc: null },
    ],
  });

  it('every design, at every size, names its numbers and when they were taken', () => {
    for (const w of WIDGET_STYLES)
      for (const size of ['compact', 'small', 'medium'] as const) {
        const text = widgetSpeech(w.key, size, s);
        expect(text, `${w.key} ${size}`).toMatch(/截至 /);
        expect(text, `${w.key} ${size}`).toMatch(/\d/);
        // The picture carries the same words as its accessible name.
        const { container } = render(<WidgetView style={w.key} size={size} snapshot={s} />);
        expect(container.querySelector('[role="img"]')!.getAttribute('aria-label')).toContain(text);
        cleanup();
      }
  });

  it('says what each design shows', () => {
    expect(widgetSpeech('countdown', 'small', s)).toMatch(/^下一次续费 Cursor Pro，3 天后，7月18日 \$20，当天共 2 笔；截至 /);
    expect(widgetSpeech('countdown', 'medium', s)).toContain('之后 7月18日 Le Chat Pro €14.99，7月22日 Claude Max $100');
    expect(widgetSpeech('timeline', 'small', s)).toMatch(/^7月18日 Cursor Pro \$20，7月18日 Le Chat Pro €14.99，7月22日 Claude Max \$100，另 1 笔；/);
    expect(widgetSpeech('timeline', 'medium', s)).toContain('共 4 笔，最近 7月18日 Cursor Pro $20；Cursor Pro 取消截止 7月18日');
    expect(widgetSpeech('ledger', 'small', s)).toMatch(/^30 天构成 \$140；Claude Max \$100，Cursor Pro \$20；另 €14.99 缺汇率，未计入；/);
    expect(widgetSpeech('calendar', 'compact', s)).toMatch(/^7 天内 2 笔扣款：7月18日 Cursor Pro \$20，7月18日 Le Chat Pro €14.99；Cursor Pro 取消截止 7月18日；/);
    expect(widgetSpeech('summary', 'small', s)).toMatch(/^30 天预计 \$140，\+ €14.99 未合计；下一笔 7月20日 Claude Max；1 项待决定；/);
    expect(widgetSpeech('quota', 'small', s)).toMatch(/^ChatGPT Plus 本周剩 18%，.+用完；Claude Max 读数未知；/);
    expect(widgetSpeech('quota', 'compact', s)).not.toContain('Claude Max');
  });

  it('is honest when there is nothing, and when the snapshot is out of date', () => {
    const empty = snap({ upcomingCharges: [], upcoming30dTotals: [], convertedTotal: null, nextDueLocalDate: null, nextDueName: null, nextDecision: null, pendingDecisionsCount: 0, composition: [] });
    expect(widgetSpeech('countdown', 'small', empty)).toMatch(/^30 天内无续费；截至/);
    expect(widgetSpeech('summary', 'compact', empty)).toMatch(/^30 天内无扣款；暂无续费；截至/);
    expect(widgetSpeech('quota', 'medium', empty)).toMatch(/^暂无额度数据；截至/);
    expect(widgetSpeech('ledger', 'small', snap({ stale: true }))).toMatch(/^数据已过期；30 天构成 \$100；/);
  });
});

describe('quota widget: bars or rings, as the 显示样式 setting says', () => {
  afterEach(cleanup);
  const s = snap({
    quotas: [
      { name: 'ChatGPT Plus', window: 'weekly', remainingFraction: 0, state: 'exhausted', resetAtUtc: '2026-07-19T00:00:00Z', runsOutAtUtc: null },
      { name: 'Cursor Pro', window: 'monthly', remainingFraction: 0.18, state: 'runs_out', resetAtUtc: '2026-07-30T00:00:00Z', runsOutAtUtc: '2026-07-17T15:00:00Z' },
      { name: 'Claude Max', window: 'weekly', remainingFraction: 0.64, state: 'ok', resetAtUtc: '2026-07-19T00:00:00Z', runsOutAtUtc: null },
      { name: 'Gemini AI Pro', window: 'five_hour', remainingFraction: null, state: 'unknown', resetAtUtc: '2026-07-15T14:00:00Z', runsOutAtUtc: null },
    ],
  });
  const layoutOf = (c: HTMLElement) => c.querySelector('[data-quota-layout]')?.getAttribute('data-quota-layout');
  const ringsOf = (c: HTMLElement) => [...c.querySelectorAll('svg[data-ring]')].map((r) => r.getAttribute('data-ring'));

  it('draws bars by default, and on request', () => {
    for (const W of [QuotaSmall, QuotaMedium]) {
      for (const props of [{}, { quotaLayout: 'bars' as const }]) {
        const { container } = render(<W snapshot={s} {...props} />);
        expect(layoutOf(container)).toBe('bars');
        expect(ringsOf(container)).toEqual([]);
        cleanup();
      }
    }
  });

  it('2×2 as rings: the same three plans, a dashed ring for an unknown one and a red track for a used-up one', () => {
    const { container } = render(<QuotaSmall snapshot={s} quotaLayout="cards" />);
    expect(layoutOf(container)).toBe('cards');
    expect(ringsOf(container)).toEqual(['empty', 'filled', 'filled']);
    expect(container.querySelector('svg[data-ring="empty"] circle')!.getAttribute('class')).toContain('stroke-danger/30');
    const w = within(screen.getByRole('img', { name: /套餐额度（2×2/ }));
    expect(w.getByText('0%')).toBeTruthy();
    expect(w.getByText(/^已用完 · /)).toBeTruthy();
    expect(w.getByText('18%')).toBeTruthy();
  });

  it('2×4 as rings: four side by side, the share inside each, never a number for an unknown one', () => {
    const { container } = render(<QuotaMedium snapshot={s} quotaLayout="cards" />);
    expect(layoutOf(container)).toBe('cards');
    expect(ringsOf(container)).toEqual(['empty', 'filled', 'filled', 'unknown']);
    const unknown = container.querySelector('svg[data-ring="unknown"]')!;
    expect(unknown.querySelectorAll('circle')).toHaveLength(1);
    expect(unknown.querySelector('circle')!.getAttribute('stroke-dasharray')).toBe('2 3');
    const w = within(screen.getByRole('img', { name: /套餐额度（2×4/ }));
    expect(w.getByText('读数未知')).toBeTruthy();
    expect(w.getByText('64%')).toBeTruthy();
    // Long names truncate inside their column instead of pushing the next one.
    for (const p of container.querySelectorAll('[data-quota-layout] p')) expect(p.className).toContain('truncate');
  });

  it('a stale snapshot dims its rings like its bars', () => {
    const { container } = render(<QuotaMedium snapshot={{ ...s, stale: true }} quotaLayout="cards" />);
    expect(container.querySelector('[data-quota-layout]')!.className).toContain('opacity-45');
    expect(screen.getByText('已过期')).toBeTruthy();
  });

  it('2×1 keeps its one key number and bar in either layout; the words are the same for both', () => {
    const bars = render(<QuotaCompact snapshot={s} />).container.innerHTML;
    cleanup();
    expect(render(<QuotaCompact snapshot={s} quotaLayout="cards" />).container.innerHTML).toBe(bars);
    cleanup();
    for (const size of ['compact', 'small', 'medium'] as const) {
      const label = (layout: 'bars' | 'cards') => {
        const { container } = render(<WidgetView style="quota" size={size} snapshot={s} quotaLayout={layout} />);
        const name = container.querySelector('[role="img"]')!.getAttribute('aria-label');
        cleanup();
        return name;
      };
      expect(label('cards')).toBe(label('bars'));
    }
  });

  it('other designs ignore the quota layout', () => {
    for (const w of WIDGET_STYLES.filter((x) => x.key !== 'quota')) {
      const { container } = render(<WidgetView style={w.key} size="small" snapshot={s} quotaLayout="cards" />);
      expect(container.querySelector('[data-quota-layout], svg[data-ring]'), w.key).toBeNull();
      cleanup();
    }
  });
});
