import type { CoverageStatus, DecisionState, MoneyAmount, ReminderStatus } from '@subpulse/core';
import { AlertTriangle, CircleDashed, CircleOff, CirclePause, CircleCheck, HelpCircle, Tag } from 'lucide-react';
import type { ReactNode } from 'react';
import { DECISION_LABEL, cx, fmtMoney } from '../lib/format';
import { Badge, type Tone } from './ui';

/* ---------- Decision state ---------- */

export const DECISION_TONE: Record<DecisionState, Tone> = {
  undecided: 'warning',
  keep: 'positive',
  cancel_planned: 'info',
  cancel_confirmed: 'neutral',
};

const DECISION_ORDER: DecisionState[] = ['undecided', 'keep', 'cancel_planned', 'cancel_confirmed'];
const DECISION_SHORT: Record<DecisionState, string> = { undecided: '待定', keep: '留用', cancel_planned: '计划退', cancel_confirmed: '已退' };

export function DecisionBadge({ state }: { state: DecisionState }) {
  return <Badge tone={DECISION_TONE[state]}>{DECISION_LABEL[state]}</Badge>;
}

/** One-tap decision switcher; four states from SPEC §1.1. */
export function DecisionControl({ value, onChange, compact }: { value: DecisionState; onChange: (v: DecisionState) => void; compact?: boolean }) {
  return (
    <div role="radiogroup" aria-label="决策状态" className="grid grid-cols-4 gap-1 rounded-md bg-subtle p-0.5">
      {DECISION_ORDER.map((s) => {
        const active = s === value;
        return (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={active}
            title={DECISION_LABEL[s]}
            onClick={() => onChange(s)}
            className={cx(
              'h-7 rounded-[7px] text-micro font-medium whitespace-nowrap transition-colors',
              active
                ? s === 'undecided'
                  ? 'bg-surface text-warn shadow-card'
                  : s === 'keep'
                    ? 'bg-surface text-pos shadow-card'
                    : s === 'cancel_planned'
                      ? 'bg-surface text-info shadow-card'
                      : 'bg-surface text-fg shadow-card'
                : 'text-fg-3 hover:text-fg',
            )}
          >
            {compact ? DECISION_SHORT[s] : DECISION_LABEL[s]}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- Money ---------- */

export function MoneyList({ totals, size = 'md' }: { totals: MoneyAmount[]; size?: 'md' | 'lg' }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {totals.map((t) => (
        <li key={t.currency} className={cx('num flex items-baseline gap-2', size === 'lg' ? 'text-title text-fg' : 'text-body text-fg')}>
          <span>{fmtMoney(t.amountMinor, t.currency)}</span>
          <span className="text-micro text-fg-3">{t.currency}</span>
        </li>
      ))}
    </ul>
  );
}

/* ---------- Coverage ---------- */

export const COVERAGE_META: Record<CoverageStatus, { label: string; tone: Tone; icon: ReactNode }> = {
  healthy: { label: '正常', tone: 'positive', icon: <CircleCheck size={12} aria-hidden /> },
  sync_stalled: { label: '同步停滞', tone: 'danger', icon: <CirclePause size={12} aria-hidden /> },
  known_gap: { label: '已知缺口', tone: 'warning', icon: <CircleOff size={12} aria-hidden /> },
  observed_zero: { label: '已观测零用量', tone: 'neutral', icon: <CircleDashed size={12} aria-hidden /> },
  unassigned_usage: { label: '待认领', tone: 'info', icon: <HelpCircle size={12} aria-hidden /> },
  unpriced_usage: { label: '未计价', tone: 'warning', icon: <Tag size={12} aria-hidden /> },
};

export function CoverageBadge({ status }: { status: CoverageStatus }) {
  const m = COVERAGE_META[status];
  return (
    <Badge tone={m.tone} icon={m.icon}>
      {m.label}
    </Badge>
  );
}

/* ---------- Reminder status ---------- */

export const REMINDER_META: Record<ReminderStatus, { label: string; tone: Tone }> = {
  pending: { label: '待排程', tone: 'neutral' },
  scheduled: { label: '已排程', tone: 'positive' },
  degraded: { label: '降级', tone: 'warning' },
  failed: { label: '失败', tone: 'danger' },
  canceled: { label: '已撤销', tone: 'outline' },
};

export function Notice({ tone = 'warning', children, action }: { tone?: 'warning' | 'info' | 'danger'; children: ReactNode; action?: ReactNode }) {
  const cls = { warning: 'bg-warn-bg text-warn', info: 'bg-info-bg text-info', danger: 'bg-danger-bg text-danger' }[tone];
  return (
    <div className={cx('flex items-start gap-2 rounded-md px-3 py-2.5 text-caption', cls)}>
      <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

export function MockPill() {
  return (
    <span className="inline-flex h-[18px] items-center rounded-sm border border-dashed border-line-strong px-1.5 font-mono text-[10px] font-medium tracking-wider text-fg-3 uppercase">
      Mock
    </span>
  );
}
