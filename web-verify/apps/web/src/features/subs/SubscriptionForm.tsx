import {
  addDays,
  daysInMonth,
  isValidLocalDate,
  listTimeZones,
  minorToDecimalString,
  parseLocalDate,
  parseMajorToMinor,
  renewalSequence,
  pickSubscription,
  termAt,
  uuidv7,
  validateSubscription,
  isCredentialUrl,
  validateTerm,
  type CycleUnit,
  type Subscription,
  type SubscriptionCategory,
  type SubscriptionTemplate,
  type SubscriptionTerm,
} from '@subpulse/core';
import { CalendarSync } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button, Chip, Field, Select, Sheet, TextArea, TextInput, Toggle } from '../../components/ui';
import { useActions } from '../../lib/actions';
import { CATEGORY_LABEL, cx, fmtCycle, fmtDate } from '../../lib/format';
import { SUPPORTED_CURRENCIES } from '../../lib/state';
import { useStore } from '../../lib/store';

interface Draft {
  name: string;
  category: SubscriptionCategory;
  amount: string;
  currency: string;
  cycleUnit: CycleUnit;
  cycleInterval: string;
  nextRenewal: string;
  anchorDay: string;
  billingZone: string;
  autoRenew: boolean;
  cancelBy: string;
  cancelUrl: string;
  remind: number[];
  notes: string;
  priceEffective: string;
}

const REMIND_CHOICES = [7, 3, 1, 0];

function draftFrom(sub: Subscription | null, term: SubscriptionTerm | null, template: SubscriptionTemplate | null, today: string): Draft {
  if (sub) {
    return {
      name: sub.name,
      category: sub.category,
      amount: term ? minorToDecimalString(term.amountMinor, term.currency) : '',
      currency: term?.currency ?? 'USD',
      cycleUnit: term?.cycleUnit ?? 'month',
      cycleInterval: String(term?.cycleInterval ?? 1),
      nextRenewal: sub.nextRenewalLocalDate,
      anchorDay: String(sub.anchorDay),
      billingZone: sub.billingZone,
      autoRenew: sub.autoRenew,
      cancelBy: sub.cancelByLocalDate ?? '',
      cancelUrl: sub.cancelActionUrl ?? '',
      remind: [...sub.remindOffsetsDays],
      notes: sub.notes,
      priceEffective: sub.nextRenewalLocalDate,
    };
  }
  const next = addDays(today, 30);
  return {
    name: template?.key === 'custom' || template?.key === 'custom-relay' ? '' : (template?.name ?? ''),
    category: template?.category ?? 'other',
    amount: template && template.amountMinor > 0 ? minorToDecimalString(template.amountMinor, template.currency) : '',
    currency: template?.currency ?? 'USD',
    cycleUnit: template?.cycleUnit ?? 'month',
    cycleInterval: String(template?.cycleInterval ?? 1),
    nextRenewal: next,
    anchorDay: String(parseLocalDate(next).day),
    billingZone: template?.billingZone ?? 'UTC',
    autoRenew: template?.autoRenew ?? true,
    cancelBy: '',
    cancelUrl: template?.cancelActionUrl ?? '',
    remind: [3, 1],
    notes: template?.note ?? '',
    priceEffective: next,
  };
}

export function SubscriptionFormSheet({
  open,
  onClose,
  editing,
  template,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  editing: Subscription | null;
  template: SubscriptionTemplate | null;
  onSaved?: (id: string) => void;
}) {
  const { data, today, toast } = useStore();
  const actions = useActions();
  const existingTerm = useMemo(() => (editing ? termAt(editing.id, data.terms, editing.nextRenewalLocalDate) : null), [editing, data.terms]);
  const [d, setD] = useState<Draft>(() => draftFrom(editing, existingTerm, template, today));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const zones = useMemo(() => listTimeZones(), []);

  useEffect(() => {
    if (open) {
      setD(draftFrom(editing, existingTerm, template, today));
      setErrors({});
    }
    // Reset only when the sheet (re)opens for a different target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.id, template?.key]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));
  const showAnchor = d.cycleUnit === 'month' || d.cycleUnit === 'year';

  const amountMinor = parseMajorToMinor(d.amount, d.currency);
  const priceChanged =
    !!editing &&
    !!existingTerm &&
    (amountMinor !== existingTerm.amountMinor ||
      d.currency !== existingTerm.currency ||
      d.cycleUnit !== existingTerm.cycleUnit ||
      Number(d.cycleInterval) !== existingTerm.cycleInterval);

  function setNextRenewal(v: string) {
    setD((p) => {
      let anchorDay = p.anchorDay;
      if (isValidLocalDate(v)) {
        const r = parseLocalDate(v);
        const monthEnd = r.day === daysInMonth(r.year, r.month);
        // Keep a later anchor (e.g. 31) only when the new date is itself a clamped month end.
        anchorDay = monthEnd && Number(p.anchorDay) >= r.day ? p.anchorDay : String(r.day);
      }
      return { ...p, nextRenewal: v, anchorDay, priceEffective: editing ? p.priceEffective : v };
    });
  }

  // Anchor is derived from the renewal date; it only needs a choice on a month-end date.
  const renewalParts = isValidLocalDate(d.nextRenewal) ? parseLocalDate(d.nextRenewal) : null;
  const isMonthEnd = !!renewalParts && renewalParts.day === daysInMonth(renewalParts.year, renewalParts.month);
  const effectiveAnchor = !renewalParts
    ? 1
    : isMonthEnd
      ? Math.min(31, Math.max(renewalParts.day, Number(d.anchorDay) || renewalParts.day))
      : renewalParts.day;
  const intervalNum = Number(d.cycleInterval);
  const previewDates = useMemo(() => {
    if (!renewalParts || !Number.isInteger(intervalNum) || intervalNum < 1 || intervalNum > 120) return [];
    try {
      return renewalSequence(d.nextRenewal, { anchorDay: effectiveAnchor, cycleUnit: d.cycleUnit, cycleInterval: intervalNum, monthEndPolicy: 'clamp_to_month_end' }, 3);
    } catch {
      return [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.nextRenewal, effectiveAnchor, d.cycleUnit, intervalNum]);
  const longInterval =
    (d.cycleUnit === 'month' && intervalNum > 12) || (d.cycleUnit === 'year' && intervalNum > 5) || (d.cycleUnit === 'week' && intervalNum > 52) || (d.cycleUnit === 'day' && intervalNum > 365);

  function submit() {
    const nowIso = new Date().toISOString();
    const id = editing?.id ?? uuidv7();
    const sub: Subscription = {
      ...(editing ?? {}),
      id,
      name: d.name.trim(),
      category: d.category,
      status: editing?.status ?? 'active',
      billingZone: d.billingZone,
      anchorDay: effectiveAnchor,
      monthEndPolicy: 'clamp_to_month_end',
      nextRenewalLocalDate: d.nextRenewal,
      // An edited renewal date invalidates a previously known exact charge instant.
      renewalAtUtc: editing && editing.nextRenewalLocalDate === d.nextRenewal ? (editing.renewalAtUtc ?? null) : null,
      cancelByLocalDate: d.cancelBy || null,
      cancelActionUrl: d.cancelUrl.trim() || null,
      decisionState: editing?.decisionState ?? 'undecided',
      autoRenew: d.autoRenew,
      remindOffsetsDays: [...d.remind].sort((a, b) => b - a),
      notes: d.notes,
      createdAtUtc: editing?.createdAtUtc ?? nowIso,
      updatedAtUtc: nowIso,
      deletedAtUtc: editing?.deletedAtUtc ?? null,
    };

    const errs: Record<string, string> = {};
    for (const i of validateSubscription(sub)) errs[i.path.split('.').pop()!] ??= i.message;
    if (sub.cancelActionUrl && isCredentialUrl(sub.cancelActionUrl)) errs.cancelActionUrl ??= '链接里不能包含账号、密码或令牌';
    if (sub.cancelByLocalDate && isValidLocalDate(sub.nextRenewalLocalDate) && sub.cancelByLocalDate > sub.nextRenewalLocalDate) {
      errs.cancelByLocalDate = '取消截止日不能晚于下次续费日';
    }
    // Month/year cycles: the renewal date must be the anchor day (or the clamped month end).
    if (showAnchor && isValidLocalDate(sub.nextRenewalLocalDate) && !errs.anchorDay) {
      const p = parseLocalDate(sub.nextRenewalLocalDate);
      if (p.day !== Math.min(sub.anchorDay, daysInMonth(p.year, p.month))) {
        errs.anchorDay = `与下次续费日（${p.day} 日）不一致`;
      }
    }

    const newTerms: SubscriptionTerm[] = [];
    if (!editing || priceChanged || !existingTerm) {
      const effective = editing ? d.priceEffective : d.nextRenewal < today ? d.nextRenewal : today;
      const term: SubscriptionTerm = {
        id: uuidv7(),
        subscriptionId: id,
        effectiveFromLocalDate: effective,
        amountMinor: amountMinor ?? -1,
        currency: d.currency,
        cycleUnit: d.cycleUnit,
        cycleInterval: Number(d.cycleInterval),
      };
      for (const i of validateTerm(term)) errs[i.path.split('.').pop()!] ??= i.message;
      if (amountMinor === null) errs.amountMinor = `金额格式无效（${d.currency} 最多 ${d.currency === 'JPY' || d.currency === 'KRW' ? 0 : 2} 位小数）`;
      newTerms.push(term);
    }

    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    actions.saveSubscription(pickSubscription(sub), newTerms);
    toast(editing ? '已保存修改' : `已添加「${sub.name}」`, 'positive');
    onSaved?.(id);
    onClose();
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      tall
      title={editing ? `编辑 · ${editing.name}` : template ? `新增 · ${template.name}` : '新增订阅'}
      footer={
        <Button variant="primary" block onClick={submit}>
          {editing ? '保存' : '添加订阅'}
        </Button>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        noValidate
      >
        <Field label="名称" htmlFor="f-name" error={errors.name}>
          <TextInput id="f-name" value={d.name} onChange={(e) => set('name', e.target.value)} placeholder="如 Claude Pro" invalid={!!errors.name} autoComplete="off" />
        </Field>

        <div className="grid grid-cols-[1fr_96px] gap-2">
          <Field label="金额" htmlFor="f-amount" error={errors.amountMinor} hint={template && template.amountMinor > 0 && !editing ? '参考价，以实际账单为准' : undefined}>
            <TextInput id="f-amount" inputMode="decimal" value={d.amount} onChange={(e) => set('amount', e.target.value)} placeholder="0.00" invalid={!!errors.amountMinor} className="num" />
          </Field>
          <Field label="币种" htmlFor="f-cur" error={errors.currency}>
            <Select id="f-cur" value={d.currency} onChange={(e) => set('currency', e.target.value)}>
              {[...new Set([...SUPPORTED_CURRENCIES, d.currency])].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-[88px_1fr] gap-2">
          <Field label="扣费间隔" htmlFor="f-int" error={errors.cycleInterval}>
            <TextInput id="f-int" inputMode="numeric" value={d.cycleInterval} onChange={(e) => set('cycleInterval', e.target.value.replace(/\D/g, ''))} className="num" />
          </Field>
          <Field label="周期" htmlFor="f-unit">
            <Select id="f-unit" value={d.cycleUnit} onChange={(e) => set('cycleUnit', e.target.value as CycleUnit)}>
              <option value="day">天</option>
              <option value="week">周</option>
              <option value="month">月</option>
              <option value="year">年</option>
            </Select>
          </Field>
        </div>
        {intervalNum >= 1 && (
          <p className={cx('-mt-2 text-caption', longInterval ? 'text-warn' : 'text-fg-3')}>
            {fmtCycle(d.cycleUnit, intervalNum)}扣一次{longInterval ? '。间隔较长，请确认；按天计费请把周期改为「天」' : ''}
          </p>
        )}

        {priceChanged && (
          <Field label="新价格生效日" htmlFor="f-eff" error={errors.effectiveFromLocalDate} hint="价格变更会新增一条价格版本，历史扣款按旧价格计算。">
            <TextInput id="f-eff" type="date" value={d.priceEffective} onChange={(e) => set('priceEffective', e.target.value)} className="num" invalid={!!errors.effectiveFromLocalDate} />
          </Field>
        )}

        <Field label="下次续费日" htmlFor="f-next" error={errors.nextRenewalLocalDate ?? errors.anchorDay}>
          <TextInput id="f-next" type="date" value={d.nextRenewal} onChange={(e) => setNextRenewal(e.target.value)} className="num" invalid={!!errors.nextRenewalLocalDate} />
        </Field>

        {renewalParts && (
          <div className="flex flex-col gap-2.5 rounded-md bg-subtle px-3 py-3">
            <div className="flex items-start gap-2">
              <CalendarSync size={15} className="mt-0.5 shrink-0 text-fg-2" aria-hidden />
              <div className="min-w-0">
                <p className="num text-body font-medium text-fg">
                  {showAnchor
                    ? d.cycleUnit === 'year'
                      ? `每${intervalNum > 1 ? ` ${intervalNum} ` : ''}年 ${renewalParts.month}月${effectiveAnchor}日扣款`
                      : `${intervalNum > 1 ? `每 ${intervalNum} 个月的` : '每月'} ${effectiveAnchor} 日扣款`
                    : `${fmtCycle(d.cycleUnit, intervalNum || 1)}扣款`}
                  {showAnchor && <span className="ml-1.5 text-caption font-normal text-fg-3">锚定日 {effectiveAnchor} 日</span>}
                </p>
                {previewDates.length > 0 && (
                  <p className="num mt-0.5 text-caption text-fg-2">之后：{previewDates.map((x) => fmtDate(x, today)).join(' · ')}</p>
                )}
              </div>
            </div>

            {showAnchor && isMonthEnd && (
              <div className="flex flex-col gap-1.5 border-t border-line pt-2.5">
                <p className="text-caption text-fg-2">这是月末日期。原本是每月几号扣款？</p>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="锚定日">
                  {Array.from({ length: 32 - renewalParts.day }, (_, i) => renewalParts.day + i).map((n) => (
                    <Chip key={n} active={effectiveAnchor === n} onClick={() => set('anchorDay', String(n))}>
                      {n} 日
                    </Chip>
                  ))}
                </div>
              </div>
            )}

            {showAnchor && (
              <p className="text-micro leading-4 text-fg-3">
                锚定日是每期扣款对齐的日期号，通常就是开通那天。遇到没有这一天的短月会在月末扣款，下个月再回到原日期——例如 31 日开通：1月31日 → 2月28日 → 3月31日，不会一路漂移到 28 日。
              </p>
            )}
          </div>
        )}

        <Field label="账单时区" htmlFor="f-zone" error={errors.billingZone} hint="服务商按哪个时区的日期扣款，与展示时区无关。">
          <Select id="f-zone" value={d.billingZone} onChange={(e) => set('billingZone', e.target.value)}>
            {zones.map((z) => (
              <option key={z}>{z}</option>
            ))}
          </Select>
        </Field>

        <Toggle checked={d.autoRenew} onChange={(v) => set('autoRenew', v)} label="自动续费" description="关闭后不计入「未来 30 天预计扣款」" />

        <Field label="最后可取消日" htmlFor="f-cancel" error={errors.cancelByLocalDate} hint={d.cancelBy ? undefined : '不填写时显示「截止日未知」，不会自动猜测。'}>
          <TextInput id="f-cancel" type="date" value={d.cancelBy} onChange={(e) => set('cancelBy', e.target.value)} className="num" invalid={!!errors.cancelByLocalDate} />
          <div className="flex flex-wrap gap-1.5">
            <Chip onClick={() => isValidLocalDate(d.nextRenewal) && set('cancelBy', addDays(d.nextRenewal, -1))}>续费前 1 天</Chip>
            <Chip onClick={() => isValidLocalDate(d.nextRenewal) && set('cancelBy', d.nextRenewal)}>续费当天</Chip>
            {d.cancelBy && <Chip onClick={() => set('cancelBy', '')}>清除</Chip>}
          </div>
        </Field>

        <Field label="退订入口链接" htmlFor="f-url" error={errors.cancelActionUrl}>
          <TextInput id="f-url" type="url" inputMode="url" value={d.cancelUrl} onChange={(e) => set('cancelUrl', e.target.value)} placeholder="https://" invalid={!!errors.cancelActionUrl} />
        </Field>

        <Field label="提前提醒" hint={d.remind.length === 0 ? '不提醒' : `提醒时间：展示时区 09:00${isValidLocalDate(d.nextRenewal) ? `，如 ${fmtDate(addDays(d.cancelBy || d.nextRenewal, -(d.remind[0] ?? 0)), today)}` : ''}`}>
          <div className="flex flex-wrap gap-1.5">
            {REMIND_CHOICES.map((n) => (
              <Chip key={n} active={d.remind.includes(n)} onClick={() => set('remind', d.remind.includes(n) ? d.remind.filter((x) => x !== n) : [...d.remind, n])}>
                {n === 0 ? '当天' : `提前 ${n} 天`}
              </Chip>
            ))}
          </div>
        </Field>

        <Field label="分类" htmlFor="f-cat">
          <Select id="f-cat" value={d.category} onChange={(e) => set('category', e.target.value as SubscriptionCategory)}>
            {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="备注" htmlFor="f-notes" hint="请勿填写 API Key 等凭据；导出备份时会自动移除疑似密钥。">
          <TextArea id="f-notes" value={d.notes} onChange={(e) => set('notes', e.target.value)} rows={3} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
