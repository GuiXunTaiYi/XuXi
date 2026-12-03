import { compareLocalDate, currencyExponent, isValidLocalDate, occurrencePaymentId, minorToDecimalString, parseMajorToMinor, uuidv7, type LocalDate, type PaymentSummary } from '@subpulse/core';
import { CheckCircle2, ChevronRight, Plus, ReceiptText, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, Divided, EmptyState, Field, Select, Sheet, TextInput } from '../../components/ui';
import { Amount } from '../../components/visual';
import { useActions } from '../../lib/actions';
import { fmtDate, fmtMoney } from '../../lib/format';
import { usePayments } from '../../lib/selectors';
import { SUPPORTED_CURRENCIES } from '../../lib/state';
import { useStore } from '../../lib/store';

/* ---------- record one payment ---------- */

export interface PaymentDraftSeed {
  subscriptionId: string;
  /** The renewal this settles, when recording from a prompt. */
  occurrence?: LocalDate | null;
  amountMinor?: number;
  currency?: string;
}

export function PaymentFormSheet({ seed, onClose }: { seed: PaymentDraftSeed | null; onClose: () => void }) {
  // Remount per seed so the form always starts from the seed's values.
  if (!seed) return null;
  return <PaymentForm key={`${seed.subscriptionId}:${seed.occurrence ?? ''}`} seed={seed} onClose={onClose} />;
}

function PaymentForm({ seed, onClose }: { seed: PaymentDraftSeed; onClose: () => void }) {
  const { data, today, toast } = useStore();
  const actions = useActions();
  const sub = data.subscriptions.find((s) => s.id === seed.subscriptionId);
  const currency0 = seed.currency ?? 'USD';
  const [date, setDate] = useState<string>(seed.occurrence ?? today);
  const [currency, setCurrency] = useState(currency0);
  const [amount, setAmount] = useState(seed.amountMinor !== undefined ? minorToDecimalString(seed.amountMinor, currency0) : '');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ date?: string; amount?: string }>({});
  const currencies = [...new Set([currency0, ...SUPPORTED_CURRENCIES])];

  const submit = () => {
    const next: typeof errors = {};
    if (!isValidLocalDate(date)) next.date = '请选择扣款日期';
    else if (compareLocalDate(date, today) > 0) next.date = '实付日期不能晚于今天';
    const minor = parseMajorToMinor(amount, currency);
    if (minor === null) next.amount = `金额格式无效（${currency} 最多 ${currencyExponent(currency)} 位小数）`;
    setErrors(next);
    if (next.date || next.amount || minor === null) return;
    actions.recordPayment({
      // A known renewal gets a deterministic id: confirming it twice (or in two tabs) stays one record.
      id: seed.occurrence ? occurrencePaymentId(seed.subscriptionId, seed.occurrence) : uuidv7(),
      subscriptionId: seed.subscriptionId,
      paidLocalDate: date,
      amountMinor: minor,
      currency,
      billingOccurrence: seed.occurrence ?? null,
      note: note.trim().slice(0, 200),
      createdAtUtc: new Date().toISOString(),
    });
    toast('已记录实付', 'positive');
    onClose();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={`记录实付 · ${sub?.name ?? ''}`}
      footer={
        <Button block variant="primary" onClick={submit}>
          保存记录
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {seed.occurrence && (
          <p className="rounded-md bg-subtle px-3 py-2 text-caption text-fg-2">
            对应 {fmtDate(seed.occurrence, today)} 的续费{seed.amountMinor !== undefined && seed.currency ? `，预计 ${fmtMoney(seed.amountMinor, seed.currency)}` : ''}
          </p>
        )}
        <Field label="扣款日期" htmlFor="p-date" error={errors.date}>
          <TextInput id="p-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className="num" invalid={!!errors.date} />
        </Field>
        <div className="grid grid-cols-[1fr_112px] gap-3">
          <Field label="实付金额" htmlFor="p-amount" error={errors.amount} hint="按账单或银行流水填写，可与订阅价不同">
            <TextInput id="p-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className="num" invalid={!!errors.amount} />
          </Field>
          <Field label="币种" htmlFor="p-cur">
            <Select id="p-cur" value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {currencies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="备注（可选）" htmlFor="p-note">
          <TextInput id="p-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="如：按人民币入账、含税" autoComplete="off" />
        </Field>
      </div>
    </Sheet>
  );
}

/* ---------- renewals that passed without a record ---------- */

export function ConfirmChargesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { today, toast } = useStore();
  const { unconfirmed } = usePayments();
  const actions = useActions();
  const [editing, setEditing] = useState<PaymentDraftSeed | null>(null);

  return (
    <>
      <Sheet open={open && !editing} onClose={onClose} title="确认已扣款">
        {unconfirmed.length === 0 ? (
          <EmptyState icon={<CheckCircle2 size={20} />} title="都已确认" body="最近 14 天的续费都有记录了。" />
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-caption text-fg-3">这些续费日已过，但还没有实付记录。确认后计入「本月已记录实付」；只问最近 14 天、添加订阅之后的续费。</p>
            <Card>
              <Divided>
                {unconfirmed.map((c) => (
                  <div key={`${c.subscriptionId}:${c.billingOccurrence}`} className="flex flex-col gap-2.5 px-card py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-body font-medium text-fg">{c.name}</p>
                        <p className="num text-caption text-fg-3">{fmtDate(c.billingOccurrence, today)} 续费 · 预计</p>
                      </div>
                      <Amount minor={c.amountMinor} currency={c.currency} />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        className="flex-1"
                        aria-label={`${c.name} 已按预计金额扣款`}
                        onClick={() => {
                          actions.recordPayment({
                            id: occurrencePaymentId(c.subscriptionId, c.billingOccurrence),
                            subscriptionId: c.subscriptionId,
                            paidLocalDate: c.billingOccurrence,
                            amountMinor: c.amountMinor,
                            currency: c.currency,
                            billingOccurrence: c.billingOccurrence,
                            note: '',
                            createdAtUtc: new Date().toISOString(),
                          });
                          toast(`已记录 ${c.name} 实付`, 'positive');
                        }}
                      >
                        已扣款
                      </Button>
                      <Button size="sm" className="flex-1" onClick={() => setEditing({ subscriptionId: c.subscriptionId, occurrence: c.billingOccurrence, amountMinor: c.amountMinor, currency: c.currency })}>
                        金额不同
                      </Button>
                      <Button size="sm" variant="ghost" aria-label={`${c.name} 未扣款`} onClick={() => actions.dismissCharge(c.subscriptionId, c.billingOccurrence)}>
                        没扣
                      </Button>
                    </div>
                  </div>
                ))}
              </Divided>
            </Card>
          </div>
        )}
      </Sheet>
      <PaymentFormSheet seed={editing} onClose={() => setEditing(null)} />
    </>
  );
}

/* ---------- Today: recorded spend + prompt ---------- */

/** "Spent" only ever comes from recorded payments; a missing rate keeps that currency apart. */
export function MonthSpendAmount({ summary, currency }: { summary: PaymentSummary; currency: string }) {
  if (summary.complete) return <Amount minor={summary.convertedMinor ?? 0} currency={currency} />;
  const missing = summary.unconvertedTotals;
  return (
    <span className="inline-flex flex-wrap items-baseline justify-end gap-x-1.5">
      {summary.partialConvertedMinor > 0 && <Amount minor={summary.partialConvertedMinor} currency={currency} />}
      {missing.map((t) => (
        <span key={t.currency} className="inline-flex items-baseline gap-1.5">
          {(summary.partialConvertedMinor > 0 || t !== missing[0]) && <span className="text-caption text-fg-3">+</span>}
          <Amount minor={t.amountMinor} currency={t.currency} />
        </span>
      ))}
    </span>
  );
}

export function PaymentsStrip() {
  const { settings, today } = useStore();
  const { month, unconfirmed, hasAny } = usePayments();
  const [open, setOpen] = useState(false);

  return (
    <>
      {unconfirmed.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex w-full items-center gap-2.5 border-t border-line px-card py-2.5 text-left transition-colors hover:bg-subtle/60"
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-info" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-caption text-fg">{unconfirmed.length} 笔续费已过，确认是否扣款</span>
          <ChevronRight size={15} className="shrink-0 text-fg-3" aria-hidden />
        </button>
      )}
      {month.count > 0 && (
        <div className="flex items-center justify-between gap-3 border-t border-line px-card py-2.5">
          <div className="min-w-0">
            <p className="text-caption text-fg-2">本月已记录实付</p>
            <p className="num text-micro text-fg-3">
              {month.count} 笔 · {fmtDate(month.fromLocalDate, today)} 起
              {!month.complete && ` · 缺 ${month.missingCurrencies.join('、')} 汇率，未合计`}
            </p>
          </div>
          <MonthSpendAmount summary={month} currency={settings.displayCurrency} />
        </div>
      )}
      <p className="border-t border-line bg-subtle/40 px-card py-2 text-micro text-fg-3">
        {hasAny ? '上方合计为预计值，「已记录实付」只来自你确认过的扣款。' : '预计值，基于自动续费订阅推算；尚未记录实际扣款流水。'}
      </p>
      <ConfirmChargesSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/* ---------- Subscription detail: history ---------- */

export function PaymentHistory({ subscriptionId, onRecord }: { subscriptionId: string; onRecord: () => void }) {
  const { data, today } = useStore();
  const actions = useActions();
  const [showAll, setShowAll] = useState(false);
  const list = data.payments
    .filter((p) => p.subscriptionId === subscriptionId)
    .sort((a, b) => compareLocalDate(b.paidLocalDate, a.paidLocalDate) || (a.createdAtUtc < b.createdAtUtc ? 1 : -1));
  const shown = showAll ? list : list.slice(0, 4);

  return (
    <section>
      <h3 className="mb-2 flex items-center justify-between px-1 text-caption text-fg-2">
        <span className="inline-flex items-center gap-1.5">
          <ReceiptText size={13} aria-hidden /> 实付记录
          {list.length > 0 && <span className="text-fg-3">· {list.length} 笔</span>}
        </span>
        <button type="button" onClick={onRecord} className="inline-flex items-center gap-0.5 font-medium text-fg hover:opacity-70">
          <Plus size={13} aria-hidden /> 记录实付
        </button>
      </h3>
      <Card>
        {list.length === 0 ? (
          <p className="px-card py-3 text-caption text-fg-3">还没有记录。确认扣款后才会出现在「本月已记录实付」里。</p>
        ) : (
          <Divided>
            {shown.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 px-card py-2.5">
                <div className="min-w-0">
                  <p className="num text-body text-fg">{fmtDate(p.paidLocalDate, today)}</p>
                  <p className="truncate text-caption text-fg-3">{p.note || (p.billingOccurrence ? `对应 ${fmtDate(p.billingOccurrence, today)} 续费` : '手动记录')}</p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <Amount minor={p.amountMinor} currency={p.currency} />
                  <button type="button" onClick={() => actions.deletePayment(p.id)} className="text-fg-3 hover:text-danger" aria-label={`删除 ${fmtDate(p.paidLocalDate, today)} 的实付记录`}>
                    <XCircle size={16} />
                  </button>
                </div>
              </div>
            ))}
            {list.length > shown.length && (
              <button type="button" onClick={() => setShowAll(true)} className="w-full px-card py-2.5 text-center text-caption text-fg-2 hover:bg-subtle/60">
                查看全部 {list.length} 笔
              </button>
            )}
          </Divided>
        )}
      </Card>
    </section>
  );
}
