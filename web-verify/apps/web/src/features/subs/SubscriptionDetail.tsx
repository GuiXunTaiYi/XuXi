import { diffDays, formatUtcOffset, termsFor } from '@subpulse/core';
import { BellRing, ExternalLink, Pause, Pencil, Play, Trash2, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DecisionControl, REMINDER_META } from '../../components/domain';
import { Badge, Button, Card, ConfirmSheet, Divided, Sheet } from '../../components/ui';
import { useActions } from '../../lib/actions';
import { CATEGORY_LABEL, STATUS_LABEL, fmtCycle, fmtDate, fmtInstant, fmtMoney, fmtRelativeDays } from '../../lib/format';
import { useStore } from '../../lib/store';
import { Amount, SubscriptionIcon } from '../../components/visual';
import { PaymentFormSheet, PaymentHistory, type PaymentDraftSeed } from '../payments/Payments';
import { SubscriptionFormSheet } from './SubscriptionForm';

function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-card py-2.5">
      <span className="shrink-0 text-caption text-fg-3">{k}</span>
      <span className="num min-w-0 text-right text-body text-fg">{v}</span>
    </div>
  );
}

export function SubscriptionDetailSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, today, settings } = useStore();
  const actions = useActions();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [recording, setRecording] = useState<PaymentDraftSeed | null>(null);
  const sub = data.subscriptions.find((s) => s.id === id) ?? null;
  const terms = useMemo(() => (sub ? termsFor(sub.id, data.terms) : []), [sub, data.terms]);
  const reminders = useMemo(() => data.reminders.filter((r) => r.subscriptionId === id), [data.reminders, id]);

  if (!sub) return null;
  const current = [...terms].reverse().find((t) => t.effectiveFromLocalDate <= sub.nextRenewalLocalDate) ?? terms[0];
  const daysToRenewal = diffDays(today, sub.nextRenewalLocalDate);

  return (
    <>
      <Sheet
        open={!!id && !editing && !confirmDelete && !recording}
        onClose={onClose}
        tall
        title={sub.name}
        footer={
          <div className="flex gap-2">
            <Button block onClick={() => setEditing(true)}>
              <Pencil size={15} aria-hidden /> 编辑
            </Button>
            {sub.status === 'active' ? (
              <Button onClick={() => actions.setStatus(sub.id, 'paused')} aria-label="暂停">
                <Pause size={15} aria-hidden /> 暂停
              </Button>
            ) : (
              <Button onClick={() => actions.setStatus(sub.id, 'active')} aria-label="恢复">
                <Play size={15} aria-hidden /> 恢复
              </Button>
            )}
            <Button variant="danger" onClick={() => setConfirmDelete(true)} aria-label="删除">
              <Trash2 size={15} aria-hidden />
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-section">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-3">
              <SubscriptionIcon name={sub.name} category={sub.category} dim={sub.status !== 'active'} />
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Badge tone={sub.status === 'active' ? 'positive' : 'neutral'}>{STATUS_LABEL[sub.status]}</Badge>
                <Badge tone="outline">{CATEGORY_LABEL[sub.category]}</Badge>
                {!sub.autoRenew && <Badge tone="outline">手动续费</Badge>}
              </div>
            </div>
            {current && (
              <p className="mt-2 flex items-baseline gap-2">
                <Amount minor={current.amountMinor} currency={current.currency} size="display" />
                <span className="text-body text-fg-3">{fmtCycle(current.cycleUnit, current.cycleInterval)}</span>
              </p>
            )}
          </div>

          <section>
            <h3 className="mb-2 px-1 text-caption text-fg-2">取消决策</h3>
            <Card className="flex flex-col gap-3 p-card">
              <DecisionControl value={sub.decisionState} onChange={(v) => actions.setDecision(sub.id, v)} />
              <div className="flex items-center justify-between text-caption">
                <span className="text-fg-3">最后可取消日</span>
                {sub.cancelByLocalDate ? (
                  <span className="num text-fg">
                    {fmtDate(sub.cancelByLocalDate, today)} · {fmtRelativeDays(diffDays(today, sub.cancelByLocalDate))}
                  </span>
                ) : (
                  <Badge>截止日未知</Badge>
                )}
              </div>
              {sub.cancelActionUrl ? (
                <a
                  href={sub.cancelActionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md border border-line text-caption font-medium text-fg hover:bg-subtle"
                >
                  前往退订页面 <ExternalLink size={13} aria-hidden />
                </a>
              ) : (
                <p className="text-caption text-fg-3">未填写退订入口链接</p>
              )}
            </Card>
          </section>

          <section>
            <h3 className="mb-2 px-1 text-caption text-fg-2">账期</h3>
            <Card>
              <Divided>
                <KV k="下次续费" v={`${fmtDate(sub.nextRenewalLocalDate, today)} · ${fmtRelativeDays(daysToRenewal)}`} />
                <KV k="锚定日" v={`${sub.anchorDay} 日（短月截断至月末）`} />
                <KV k="账单时区" v={<span>{sub.billingZone} <span className="text-fg-3">{formatUtcOffset(sub.billingZone)}</span></span>} />
                <KV k="精确扣款时刻" v={sub.renewalAtUtc ? fmtInstant(sub.renewalAtUtc, settings.displayZone) : <span className="text-fg-3">未知</span>} />
              </Divided>
            </Card>
          </section>

          <section>
            <h3 className="mb-2 px-1 text-caption text-fg-2">价格版本</h3>
            <Card>
              <Divided>
                {[...terms].reverse().map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 px-card py-2.5">
                    <div className="min-w-0">
                      <p className="num text-body text-fg">
                        {fmtMoney(t.amountMinor, t.currency)} <span className="text-fg-3">{fmtCycle(t.cycleUnit, t.cycleInterval)}</span>
                      </p>
                      <p className="num text-caption text-fg-3">自 {fmtDate(t.effectiveFromLocalDate, today)} 起</p>
                    </div>
                    {t === current ? (
                      <Badge tone="info">当前</Badge>
                    ) : terms.length > 1 ? (
                      <button type="button" onClick={() => actions.deleteTerm(t.id)} className="text-fg-3 hover:text-danger" aria-label="删除此价格版本">
                        <XCircle size={16} />
                      </button>
                    ) : null}
                  </div>
                ))}
              </Divided>
            </Card>
          </section>

          <PaymentHistory
            subscriptionId={sub.id}
            onRecord={() => setRecording({ subscriptionId: sub.id, amountMinor: current?.amountMinor, currency: current?.currency })}
          />

          <section>
            <h3 className="mb-2 flex items-center gap-1.5 px-1 text-caption text-fg-2">
              <BellRing size={13} aria-hidden /> 提醒排程
              <span className="text-fg-3">· 应用内队列</span>
            </h3>
            <Card>
              {reminders.length === 0 ? (
                <p className="px-card py-3 text-caption text-fg-3">
                  {sub.status !== 'active' || sub.decisionState === 'cancel_confirmed' ? '已停止生成新的提醒' : sub.remindOffsetsDays.length === 0 ? '未设置提醒' : '暂无未来提醒'}
                </p>
              ) : (
                <Divided>
                  {reminders.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-3 px-card py-2.5">
                      <div className="min-w-0">
                        <p className="num text-body text-fg">{fmtInstant(r.fireAtUtc, settings.displayZone)}</p>
                        <p className="text-caption text-fg-3">
                          {r.targetKind === 'cancel_by' ? '取消截止' : '续费'} {fmtDate(r.billingOccurrence, today)} · {r.offsetDays === 0 ? '当天' : `提前 ${r.offsetDays} 天`}
                          {r.desiredRevision > 1 && ` · 第 ${r.desiredRevision} 版`}
                        </p>
                      </div>
                      <Badge tone={REMINDER_META[r.status].tone}>{REMINDER_META[r.status].label}</Badge>
                    </div>
                  ))}
                </Divided>
              )}
            </Card>
          </section>

          {sub.notes && (
            <section>
              <h3 className="mb-2 px-1 text-caption text-fg-2">备注</h3>
              <p className="rounded-lg border border-line bg-surface p-card text-body whitespace-pre-wrap text-fg-2">{sub.notes}</p>
            </section>
          )}
        </div>
      </Sheet>

      <PaymentFormSheet seed={recording} onClose={() => setRecording(null)} />
      <SubscriptionFormSheet open={editing} onClose={() => setEditing(false)} editing={sub} template={null} />
      <ConfirmSheet
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="删除订阅？"
        body={`「${sub.name}」将从列表、预计扣款和提醒中移除。可通过导入此前的备份恢复。`}
        confirmLabel="删除"
        danger
        onConfirm={() => {
          actions.softDelete(sub.id);
          onClose();
        }}
      />
    </>
  );
}
