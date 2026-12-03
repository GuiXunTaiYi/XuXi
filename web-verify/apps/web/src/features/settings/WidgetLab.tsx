import { isSnapshotStale, withStaleness, type Subscription, type WidgetSnapshot } from '@subpulse/core';
import { ChevronDown, ChevronUp, Plus, RefreshCw } from 'lucide-react';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { WidgetHome, widgetTitle } from '../../components/WidgetHome';
import { styleOf, WIDGET_STYLES, WidgetView } from '../../components/WidgetPreview';
import { Button, Card, Divided, IconButton, SectionHeader, Segmented, Sheet, Toggle } from '../../components/ui';
import { cx, fmtInstant } from '../../lib/format';
import { useQuotaFeed } from '../../lib/quotaFeed';
import { MAX_WIDGETS, WIDGET_SIZE_LABEL, WIDGET_SIZES, type WidgetConfig, type WidgetSize, type WidgetStyleKey } from '../../lib/state';
import { useStore } from '../../lib/store';
import { draftSnapshot, newWidgetId } from '../../lib/widgets';

/*
 * The previewed home screen: up to eight widgets, each with its own design, size and
 * the subscriptions it counts. Tap a widget (or its row) to edit it; the arrows move it.
 * A web app cannot place widgets on the phone's real home screen (that needs a native
 * shell), so this is where they are designed and checked.
 */

const DAY_MS = 24 * 3_600_000;

/** Proportions of a size, drawn small next to its name. */
const GLYPH: Record<WidgetSize, { width: number; height: number }> = { compact: { width: 14, height: 7 }, small: { width: 14, height: 14 }, medium: { width: 28, height: 14 } };

function SizeGlyph({ size }: { size: WidgetSize }) {
  return (
    <span className="flex w-8 shrink-0 justify-center" aria-hidden>
      <span className="rounded-[3px] border-[1.5px] border-fg-3" style={GLYPH[size]} />
    </span>
  );
}

/** Which subscriptions a widget counts, in a few words. */
function scopeText(w: WidgetConfig, live: Subscription[]): { text: string; missing: boolean } {
  if (!w.subscriptionIds) return { text: '全部订阅', missing: false };
  const picked = new Set(w.subscriptionIds);
  const names = live.filter((s) => picked.has(s.id)).map((s) => s.name);
  if (names.length === 0) return { text: '所选订阅都已删除', missing: true };
  return { text: names.length <= 2 ? names.join('、') : `${names[0]}等 ${names.length} 个订阅`, missing: false };
}

type Editing = { widget: WidgetConfig; isNew: boolean };

export function WidgetLab({ header }: { header: (action: ReactNode) => ReactNode }) {
  const { data, nowMs, mutate, settings, updateSettings, toast } = useStore();
  const feed = useQuotaFeed();
  const [simulateStale, setSimulateStale] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const widgets = settings.widgets;
  const live = data.subscriptions.filter((s) => !s.deletedAtUtc);
  const snap = data.widgetSnapshot;
  const full = widgets.length >= MAX_WIDGETS;

  // Real staleness of each persisted snapshot, or a copy aged by one day to demo the stale state.
  const show = (s: WidgetSnapshot) => (simulateStale ? withStaleness({ ...s, asOfUtc: new Date(Date.parse(s.asOfUtc) - DAY_MS).toISOString() }, nowMs) : withStaleness(s, nowMs));
  const setWidgets = (next: WidgetConfig[]) => updateSettings({ widgets: next });
  const move = (i: number, by: -1 | 1) => {
    const next = [...widgets];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    setWidgets(next);
  };
  const add = () => setEditing({ widget: { id: newWidgetId(nowMs), style: 'countdown', size: 'small', subscriptionIds: null }, isNew: true });
  /** After the sheet hands focus back (to a row that may be gone), put it somewhere that exists. */
  const focusAfterClose = (rowId: string | null) =>
    window.setTimeout(() => {
      const row = rowId ? document.querySelector<HTMLElement>(`[data-widget-row="${rowId}"]`) : null;
      (row ?? document.querySelector<HTMLElement>('[data-widget-add]:not([disabled])') ?? document.querySelector<HTMLElement>('[data-widget-list]'))?.focus();
    });
  const save = (w: WidgetConfig, isNew: boolean) => {
    // The list may have changed in another tab while the sheet was open.
    if (isNew && widgets.length >= MAX_WIDGETS) return toast(`已经有 ${MAX_WIDGETS} 个小组件，删掉一个再添加`, 'danger');
    if (!isNew && !widgets.some((x) => x.id === w.id)) {
      setEditing(null);
      return toast('这个小组件已在别处删除');
    }
    setWidgets(isNew ? [...widgets, w] : widgets.map((x) => (x.id === w.id ? w : x)));
    setEditing(null);
    toast(isNew ? '已添加小组件' : '已保存小组件');
    if (isNew) focusAfterClose(w.id);
  };
  const remove = (id: string) => {
    const i = widgets.findIndex((x) => x.id === id);
    setWidgets(widgets.filter((x) => x.id !== id));
    setEditing(null);
    toast('已删除小组件');
    focusAfterClose((widgets[i + 1] ?? widgets[i - 1])?.id ?? null);
  };
  const loading = feed.status === 'loading';

  return (
    <>
      {header(
        <Button
          size="sm"
          variant="ghost"
          disabled={loading}
          onClick={() => {
            feed.refresh(); // plan limits: the widgets update when the gateway answers
            mutate((s) => s); // charges and decisions: right now
          }}
        >
          <RefreshCw size={13} aria-hidden className={cx(loading && 'motion-safe:animate-spin')} /> {loading ? '刷新中' : '刷新'}
        </Button>,
      )}

      <section>
        <div className="-mx-page flex justify-center bg-subtle py-5">
          {widgets.length > 0 ? (
            <WidgetHome widgets={widgets} data={data} show={show} quotaLayout={settings.layouts.widgets} onEdit={(w) => setEditing({ widget: w, isNew: false })} />
          ) : (
            <div className="flex h-[168px] flex-col items-center justify-center gap-2 text-caption text-fg-3">
              还没有小组件
              <Button size="sm" onClick={add} data-widget-add>
                <Plus size={13} aria-hidden /> 添加小组件
              </Button>
            </div>
          )}
        </div>
        {snap && (
          <p className="num mt-2 px-1 text-micro text-fg-2">
            快照 #{snap.snapshotRev} · 截至 {fmtInstant(show(snap).asOfUtc, settings.displayZone)} · {show(snap).stale ? '已标记过期' : '数据新鲜'}
          </p>
        )}
      </section>

      {widgets.length > 0 && (
        <section>
          <SectionHeader
            title="我的小组件"
            meta={`${widgets.length} / ${MAX_WIDGETS}`}
            action={
              <Button size="sm" variant="ghost" className="-mr-2" disabled={full} onClick={add} data-widget-add>
                <Plus size={13} aria-hidden /> 添加
              </Button>
            }
          />
          <Card>
            <div tabIndex={-1} data-widget-list aria-label="我的小组件" role="group" className="focus:outline-none">
            <Divided inset={60}>
              {widgets.map((w, i) => {
                const scope = scopeText(w, live);
                return (
                  <div key={w.id} className="flex items-center pr-1.5">
                    <button type="button" data-widget-row={w.id} onClick={() => setEditing({ widget: w, isNew: false })} className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 py-2.5 pl-card text-left">
                      <SizeGlyph size={w.size} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body text-fg">{widgetTitle(w)}</span>
                        <span className={cx('block truncate text-caption', scope.missing ? 'text-warn' : 'text-fg-3')}>{scope.text}</span>
                      </span>
                    </button>
                    <IconButton label={`上移第 ${i + 1} 个：${widgetTitle(w)}`} disabled={i === 0} onClick={() => move(i, -1)} className="disabled:pointer-events-none disabled:opacity-30">
                      <ChevronUp size={16} />
                    </IconButton>
                    <IconButton label={`下移第 ${i + 1} 个：${widgetTitle(w)}`} disabled={i === widgets.length - 1} onClick={() => move(i, 1)} className="disabled:pointer-events-none disabled:opacity-30">
                      <ChevronDown size={16} />
                    </IconButton>
                  </div>
                );
              })}
            </Divided>
            </div>
          </Card>
          <p className="mt-2 px-1 text-micro text-fg-2">
            {full ? `最多 ${MAX_WIDGETS} 个，删掉一个才能再添加。` : '点小组件或这一行编辑；箭头调整在桌面上的顺序。'}网页应用没法把小组件放到手机桌面，需要原生壳，这里只是预览。
          </p>
        </section>
      )}

      <Card className="flex flex-col gap-3 p-card">
        <Toggle checked={simulateStale} onChange={setSimulateStale} label="模拟数据过期" description="把快照时间拨回 24 小时，验证小组件不会把昨天的数字当成今天。" />
        <p className="text-micro text-fg-3">过期规则：展示时区跨日，或快照超过 6 小时。当前真实快照{snap && isSnapshotStale(snap, nowMs) ? '已过期' : '未过期'}。</p>
      </Card>

      {editing && <WidgetEditor key={editing.widget.id} editing={editing} live={live} onClose={() => setEditing(null)} onSave={save} onDelete={remove} />}
    </>
  );
}

function WidgetEditor({
  editing,
  live,
  onClose,
  onSave,
  onDelete,
}: {
  editing: Editing;
  live: Subscription[];
  onClose: () => void;
  onSave: (w: WidgetConfig, isNew: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const { data, settings, nowMs } = useStore();
  const feed = useQuotaFeed();
  const { widget, isNew } = editing;
  const hintId = useId();
  const [style, setStyle] = useState<WidgetStyleKey>(widget.style);
  const [size, setSize] = useState<WidgetSize>(widget.size);
  const [all, setAll] = useState(widget.subscriptionIds === null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(widget.subscriptionIds ?? []));

  // Deleted subscriptions drop out of the pick; the order follows the subscription list.
  const ids = live.filter((s) => picked.has(s.id)).map((s) => s.id);
  const valid = all || ids.length > 0;
  // A string stands for the pick in the memo deps: null = all, '' = none picked yet.
  const pickKey = all ? null : ids.join(',');
  const preview = useMemo(
    () => withStaleness(draftSnapshot({ settings, data }, pickKey === null ? null : pickKey ? pickKey.split(',') : [], nowMs), nowMs),
    [settings, data, nowMs, pickKey],
  );
  const withQuota = new Set(feed.readings.map((r) => r.subscriptionId));
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Sheet
      open
      onClose={onClose}
      title={isNew ? '添加小组件' : '编辑小组件'}
      tall
      footer={
        <div className="flex gap-2">
          {!isNew && (
            <Button variant="danger" onClick={() => onDelete(widget.id)}>
              删除
            </Button>
          )}
          <Button variant="primary" block disabled={!valid} onClick={() => onSave({ id: widget.id, style, size, subscriptionIds: all ? null : ids }, isNew)}>
            {isNew ? '添加' : '保存'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="-mx-page flex h-[200px] items-center justify-center bg-subtle">
          <WidgetView style={style} size={size} snapshot={preview} quotaLayout={settings.layouts.widgets} />
        </div>

        <div className="flex flex-col gap-2">
          <Segmented<WidgetStyleKey> label="小组件样式" size="sm" value={style} onChange={setStyle} options={WIDGET_STYLES.map((w) => ({ value: w.key, label: w.name, title: w.description }))} />
          <p className="px-1 text-caption text-fg-3">{styleOf(style).description}</p>
        </div>

        <Segmented<WidgetSize> label="小组件尺寸" value={size} onChange={setSize} options={WIDGET_SIZES.map((s) => ({ value: s, label: WIDGET_SIZE_LABEL[s] }))} />

        <div className="flex flex-col gap-2">
          <Card className="p-card">
            <Toggle checked={all} onChange={setAll} label="全部订阅" description={all ? '以后新加的订阅也会算进来。' : '只算下面选中的订阅：合计、下一笔扣款和额度都只看它们。'} />
          </Card>
          {/* Always mounted, so screen readers hear the hint when it appears. */}
          <p id={hintId} aria-live="polite" className={cx('px-1 text-caption text-warn', valid && 'sr-only')}>
            {valid ? '' : '至少选一个订阅。'}
          </p>
          {!all && live.length === 0 && (
            <Card className="p-card text-caption text-fg-2">还没有订阅，先在「订阅」里添加。</Card>
          )}
          {!all && live.length > 0 && (
            <fieldset aria-describedby={hintId}>
              <legend className="sr-only">只统计这些订阅</legend>
              <Card>
              <Divided inset={44}>
                {live.map((s) => (
                  <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-card py-2">
                    <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} className="h-4 w-4 shrink-0 accent-fg" />
                    <span className="min-w-0 flex-1 truncate text-body text-fg">{s.name}</span>
                    {style === 'quota' && !withQuota.has(s.id) && <span className="shrink-0 text-micro text-fg-2">无额度数据</span>}
                    {s.status !== 'active' && <span className="shrink-0 text-micro text-fg-2">{s.status === 'paused' ? '已暂停' : '已取消'}</span>}
                  </label>
                ))}
              </Divided>
              </Card>
            </fieldset>
          )}
        </div>
      </div>
    </Sheet>
  );
}
