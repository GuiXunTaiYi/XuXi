import { parseBackup } from '@subpulse/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { SAMPLE_IDS } from '../../lib/sample';
import { mountStore, readStored } from '../../test/helpers';

const nav = (name: string) => within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: new RegExp(name) });

async function mountApp() {
  const tab = await mountStore(<App />);
  await screen.findByText('未来 30 天预计扣款');
  return tab;
}

describe('recorded payments', () => {
  let exported: Blob | null = null;
  beforeEach(() => {
    exported = null;
    URL.createObjectURL = vi.fn((b: Blob) => {
      exported = b;
      return 'blob:test';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks about renewals that passed, records or dismisses them, and updates "recorded this month"', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    // Fresh sample data has no payments: nothing is presented as already spent.
    expect(tab.get().data.payments).toHaveLength(0);
    expect(screen.queryByText('本月已记录实付')).toBeNull();
    const before = 0;

    await user.click(screen.getByRole('button', { name: /\d+ 笔续费已过/ }));
    const dialog = screen.getByRole('dialog', { name: '确认已扣款' });
    const asked = within(dialog).getAllByRole('button', { name: /已按预计金额扣款$/ }).length;
    expect(asked).toBeGreaterThanOrEqual(2);
    await user.click(within(dialog).getAllByRole('button', { name: 'GPU 推理节点 已按预计金额扣款' })[0]!);

    const added = tab.get().data.payments.at(-1)!;
    expect(tab.get().data.payments).toHaveLength(before + 1);
    expect(added).toMatchObject({ subscriptionId: SAMPLE_IDS.gpuWeekly, amountMinor: 900, currency: 'USD' });
    expect(added.paidLocalDate).toBe(added.billingOccurrence);
    expect(screen.getByText('本月已记录实付')).toBeTruthy();
    expect(screen.getByText(/^1 笔 · .*起/)).toBeTruthy();

    // Confirming the same renewal again (e.g. from a second tab) keeps one record.
    act(() => tab.get().updateData((d) => ({ ...d, payments: [...d.payments.filter((p) => p.id !== added.id), { ...added, createdAtUtc: new Date().toISOString() }] })));
    expect(tab.get().data.payments).toHaveLength(1);

    // "Not charged" for everything else.
    for (let i = 1; i < asked; i++) await user.click(within(dialog).getAllByRole('button', { name: /未扣款$/ })[0]!);
    expect(within(dialog).getByText('都已确认')).toBeTruthy();
    expect(tab.get().data.payments).toHaveLength(before + 1);
    expect(tab.get().data.dismissedCharges).toHaveLength(asked - 1);
    expect(tab.get().data.dismissedCharges.some((k) => k.startsWith(`${SAMPLE_IDS.gemini}:`))).toBe(true);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: /笔续费已过/ })).toBeNull();
    await waitFor(async () => expect((await readStored())?.data.payments).toHaveLength(before + 1));
  });

  it('records an amount that differs from the plan, rejects future dates, and deletes a record', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    await user.click(nav('订阅'));
    await user.click(screen.getByRole('button', { name: /Cursor Pro/ }));
    await user.click(within(screen.getByRole('dialog', { name: 'Cursor Pro' })).getByRole('button', { name: '记录实付' }));

    const form = screen.getByRole('dialog', { name: '记录实付 · Cursor Pro' });
    expect((within(form).getByLabelText('实付金额') as HTMLInputElement).value).toBe('20.00');
    fireEvent.change(within(form).getByLabelText('扣款日期'), { target: { value: '2026-12-31' } });
    await user.click(within(form).getByRole('button', { name: '保存记录' }));
    expect(within(form).getByText('实付日期不能晚于今天')).toBeTruthy();

    fireEvent.change(within(form).getByLabelText('扣款日期'), { target: { value: tab.get().today } });
    await user.clear(within(form).getByLabelText('实付金额'));
    await user.type(within(form).getByLabelText('实付金额'), '145.2');
    await user.selectOptions(within(form).getByLabelText('币种'), 'CNY');
    await user.type(within(form).getByLabelText('备注（可选）'), '按人民币入账');
    await user.click(within(form).getByRole('button', { name: '保存记录' }));

    const mine = () => tab.get().data.payments.filter((p) => p.subscriptionId === SAMPLE_IDS.cursorPro);
    expect(mine()).toHaveLength(1);
    expect(mine().find((p) => p.currency === 'CNY')).toMatchObject({ amountMinor: 14520, paidLocalDate: tab.get().today, billingOccurrence: null, note: '按人民币入账' });

    const detail = screen.getByRole('dialog', { name: 'Cursor Pro' });
    expect(within(detail).getByText('按人民币入账')).toBeTruthy();
    await user.click(within(detail).getByRole('button', { name: /的实付记录$/ }));
    expect(mine()).toHaveLength(0);
  });

  it('keeps payments in backups and restores them', async () => {
    const user = userEvent.setup();
    const tab = await mountApp();
    act(() =>
      tab.get().updateData((d) => ({
        ...d,
        payments: [{ id: 'p-test-1', subscriptionId: SAMPLE_IDS.claudeMax, paidLocalDate: tab.get().today, amountMinor: 10000, currency: 'USD', billingOccurrence: null, note: '', createdAtUtc: new Date().toISOString() }],
      })),
    );
    const count = 1;
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /导出 JSON 备份/ }));
    const text = await exported!.text();
    const parsed = parseBackup(text);
    expect(parsed.ok && parsed.bundle.payments).toHaveLength(count);

    act(() => tab.get().clearAll());
    expect(tab.get().data.payments).toHaveLength(0);
    await user.upload(document.querySelector('input[type=file]') as HTMLInputElement, new File([text], 'b.json', { type: 'application/json' }));
    const confirm = await screen.findByRole('dialog', { name: '从备份恢复？' });
    expect(within(confirm).getByText(new RegExp(`${count} 条实付记录`))).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: '替换当前数据' }));
    await waitFor(() => expect(tab.get().data.payments).toHaveLength(count));
  });

  it('never shows a recorded-spend line without payments', async () => {
    const tab = await mountApp();
    act(() => tab.get().updateData((d) => ({ ...d, payments: [], dismissedCharges: [] })));
    expect(screen.queryByText('本月已记录实付')).toBeNull();
    expect(screen.queryByText(/本月已花/)).toBeNull();
    expect(screen.getByText(/尚未记录实际扣款流水/)).toBeTruthy();
    // The prompt is still offered: it is how the first record gets made.
    expect(screen.getByRole('button', { name: /笔续费已过/ })).toBeTruthy();
  });
});

describe('calendar export', () => {
  afterEach(() => vi.restoreAllMocks());

  it('downloads an .ics with the upcoming dates and nothing private', async () => {
    let file: Blob | null = null;
    let name = '';
    URL.createObjectURL = vi.fn((b: Blob) => {
      file = b;
      return 'blob:test';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    const user = userEvent.setup();
    await mountApp();
    await user.click(nav('设置'));
    await user.click(screen.getByRole('button', { name: /提醒与日历/ }));
    await user.click(screen.getByRole('button', { name: /导出到日历/ }));
    expect(name).toMatch(/^subpulse-reminders-\d{4}-\d{2}-\d{2}\.ics$/);
    const ics = await file!.text();
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('SUMMARY:最后取消日：Cursor Pro');
    expect(ics).toContain('SUMMARY:Claude Max 续费 USD 100.00');
    // Notes (which may hold anything) are never exported.
    expect(ics).not.toContain('从 Pro 升级到 Max');
    expect(screen.getByText(/已导出 \d+ 个日期到日历文件/)).toBeTruthy();
  });
});
