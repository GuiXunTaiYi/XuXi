import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SheetRootContext } from '../../components/ui';
import { SAMPLE_IDS } from '../../lib/sample';
import { mountStore, setLayout } from '../../test/helpers';
import { SubsTab } from './SubsTab';

const group = (name: '活跃' | '已暂停' | '已取消') => within(screen.getByRole('region', { name }));
const cardOf = (name: string) => screen.getAllByRole('listitem').find((li) => li.textContent?.includes(name))!;
const ringOf = (el: HTMLElement) => el.querySelector('svg[data-ring]');

async function mountSubs(layout: 'bars' | 'cards') {
  // Sheets portal into the root the app shell provides.
  const tab = await mountStore(
    <SheetRootContext.Provider value={document.body}>
      <SubsTab />
    </SheetRootContext.Provider>,
  );
  setLayout(tab, 'subs', layout);
  return tab;
}

describe('subscriptions follow the 显示样式 setting', () => {
  it('bars: one card per group with a row per subscription and the cycle hairline, no rings', async () => {
    await mountSubs('bars');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(document.querySelector('svg[data-ring]')).toBeNull();
    expect(group('活跃').getAllByRole('button')).toHaveLength(8);
    expect(group('已暂停').getAllByRole('button')).toHaveLength(1);
    const claude = group('活跃').getByRole('button', { name: /Claude Max/ });
    expect(claude.querySelector('[title^="本期已过"]')).toBeTruthy();
    expect(claude.textContent).toContain('6 天后续费');
  });

  it('cards: two columns per group, a cycle ring only where there is a real cycle', async () => {
    await mountSubs('cards');
    const active = group('活跃').getByRole('list');
    expect(active.className).toContain('grid-cols-2');
    expect(within(active).getAllByRole('listitem')).toHaveLength(8);
    expect(within(group('已暂停').getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
    // Seven active auto-renewing plans have rings; manual DeepSeek and paused Midjourney do not.
    expect(document.querySelectorAll('svg[data-ring]')).toHaveLength(7);
    expect(ringOf(cardOf('DeepSeek API'))).toBeNull();
    expect(cardOf('DeepSeek API').textContent).toContain('手动续费 · API 额度');
    expect(ringOf(cardOf('Midjourney'))).toBeNull();
    expect(cardOf('Midjourney').textContent).toMatch(/已暂停 · 原定 /);
    expect(within(cardOf('Midjourney')).getByText('Midjourney').className).toContain('text-fg-2');
  });

  it('shows each service\'s own mark in rows, ring-less cards, the template picker and the detail', async () => {
    const user = userEvent.setup();
    const tab = await mountSubs('bars');
    const iconIn = (el: Element) => el.querySelector('[data-brand], [data-category]')!;
    const row = (name: string) => group('活跃').getByRole('button', { name: new RegExp(name) });
    expect(iconIn(row('Claude Max')).getAttribute('data-brand')).toBe('claude');
    expect(iconIn(row('ChatGPT Plus')).getAttribute('data-brand')).toBe('openai');
    expect(iconIn(row('Le Chat Pro')).getAttribute('data-brand')).toBe('mistral');
    expect(iconIn(row('DeepSeek API')).getAttribute('data-brand')).toBe('deepseek');
    // No brand in the name: the category icon, as before.
    expect(iconIn(row('GPU 推理节点')).getAttribute('data-category')).toBe('infra');
    expect(iconIn(group('已暂停').getByRole('button')).getAttribute('data-brand')).toBe('midjourney');

    setLayout(tab, 'subs', 'cards');
    expect(iconIn(cardOf('DeepSeek API')).getAttribute('data-brand')).toBe('deepseek');
    expect(iconIn(cardOf('Midjourney')).getAttribute('data-brand')).toBe('midjourney');

    await user.click(within(cardOf('Claude Max')).getByRole('button'));
    expect(within(await screen.findByRole('dialog', { name: 'Claude Max' })).getByText('活跃').closest('div')!.parentElement!.querySelector('[data-brand="claude"]')).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: '新增订阅' }));
    const picker = within(await screen.findByRole('dialog', { name: '选择模板' }));
    expect(picker.getByRole('button', { name: /Cursor Pro/ }).querySelector('[data-brand]')!.getAttribute('data-brand')).toBe('cursor');
    expect(picker.getByRole('button', { name: /自定义订阅/ }).querySelector('[data-category]')!.getAttribute('data-category')).toBe('other');
  });

  it('cards: days left inside the ring, orange from 3 days out, calm otherwise', async () => {
    await mountSubs('cards');
    const cursor = cardOf('Cursor Pro'); // renews in 3 days
    expect(within(cursor).getByRole('img', { name: '本期还剩 3 天' })).toBeTruthy();
    expect(ringOf(cursor)!.querySelector('circle[stroke="currentColor"]')!.getAttribute('class')).toContain('text-warn');
    expect(within(cursor).getByText(/续费$/).className).toContain('text-warn');
    const claude = cardOf('Claude Max'); // 6 days
    expect(within(claude).getByRole('img', { name: '本期还剩 6 天' })).toBeTruthy();
    expect(ringOf(claude)!.querySelector('circle[stroke="currentColor"]')!.getAttribute('class')).toContain('text-fg-2');
    expect(within(claude).getByText(/续费$/).className).toContain('text-fg-3');
  });

  it('cards: the ring fills exactly as far as the list hairline', async () => {
    const tab = await mountSubs('bars');
    const hairline = (name: string) => group('活跃').getByRole('button', { name: new RegExp(name) }).querySelector<HTMLElement>('[title^="本期已过"] > div')!;
    const bars = Object.fromEntries(['Claude Max', 'Cursor Pro', 'GPU 推理节点', 'GitHub Copilot Pro'].map((n) => [n, parseFloat(hairline(n).style.width) / 100]));
    setLayout(tab, 'subs', 'cards');
    const c = 2 * Math.PI * 20; // 44px ring, 4px stroke
    for (const [name, frac] of Object.entries(bars)) {
      const arc = ringOf(cardOf(name))!.querySelector('circle[stroke="currentColor"]');
      expect(arc ? parseFloat(arc.getAttribute('stroke-dasharray')!) / c : 0, name).toBeCloseTo(frac, 5);
    }
  });

  it('cards: amount with its cycle unit, and the decision badge unless the plan is kept', async () => {
    await mountSubs('cards');
    expect(cardOf('GPU 推理节点').textContent).toContain('/周');
    expect(cardOf('GitHub Copilot Pro').textContent).toContain('/年');
    expect(cardOf('Claude Max').textContent).toMatch(/\$100\.00\/月/);
    expect(within(cardOf('Claude Max')).getByText('待决定')).toBeTruthy();
    expect(within(cardOf('Cursor Pro')).getByText('计划取消')).toBeTruthy();
    expect(within(cardOf('Gemini AI Pro')).queryByText('继续留用')).toBeNull();
  });

  it('cards: renewing today says so; a canceled plan gets its own group, greyed, without a cycle', async () => {
    const tab = await mountSubs('cards');
    const today = tab.get().today;
    act(() =>
      tab.get().updateData((d) => ({
        ...d,
        subscriptions: d.subscriptions.map((s) =>
          s.id === SAMPLE_IDS.claudeMax ? { ...s, nextRenewalLocalDate: today } : s.id === SAMPLE_IDS.mistral ? { ...s, status: 'canceled' as const } : s,
        ),
      })),
    );
    expect(within(cardOf('Claude Max')).getByRole('img', { name: '今天续费' }).textContent).toBe('今天');
    const canceled = group('已取消').getByRole('listitem');
    expect(canceled.textContent).toContain('Le Chat Pro');
    expect(ringOf(canceled)).toBeNull();
    expect(canceled.textContent).toMatch(/已取消 · 原定 /);
    expect(canceled.textContent).not.toContain('待决定');
  });

  it('cards: tapping a card opens its detail; search, filters and the empty state still work', async () => {
    const user = userEvent.setup();
    await mountSubs('cards');
    await user.click(within(cardOf('Cursor Pro')).getByRole('button'));
    expect(await screen.findByRole('dialog', { name: 'Cursor Pro' })).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.type(screen.getByRole('searchbox', { name: '搜索订阅' }), 'cursor');
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('Cursor Pro')]);
    await user.clear(screen.getByRole('searchbox', { name: '搜索订阅' }));

    await user.click(screen.getByRole('button', { name: /^已暂停/ }));
    expect(screen.queryByRole('region', { name: '活跃' })).toBeNull();
    expect(group('已暂停').getAllByRole('listitem')).toHaveLength(1);

    await user.type(screen.getByRole('searchbox', { name: '搜索订阅' }), 'nothing like this');
    expect(screen.getByText('没有匹配的订阅')).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});
