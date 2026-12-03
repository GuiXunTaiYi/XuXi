import {
  createBackup,
  formatUtcOffset,
  listTimeZones,
  parseBackup,
  serializeBackup,
  validateFxRate,
  SEASON_LABEL,
  type BackupBundle,
  type Season,
  type FxRate,
} from '@subpulse/core';
import { ArrowLeftRight, BellRing, ChevronLeft, CircleGauge, Coins, Download, Globe, LayoutGrid, LayoutTemplate, Megaphone, Monitor, Moon, Palette, Plus, RefreshCw, Rows3, Sun, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Notice } from '../../components/domain';
import { Badge, Button, Card, ConfirmSheet, Divided, Field, IconTile, ListRow, PageHeader, SectionHeader, Segmented, Select, Sheet, TextInput } from '../../components/ui';
import { fxKey, useActions } from '../../lib/actions';
import { cx, fmtDate } from '../../lib/format';
import { useNotificationPref } from '../../lib/notifications';
import { useMissingRates } from '../../lib/selectors';
import {
  LAYOUT_LABEL,
  LAYOUT_SURFACE_LABEL,
  LAYOUT_SURFACES,
  layoutsSummary,
  QUOTA_REFRESH_MINUTES,
  SUPPORTED_CURRENCIES,
  type LayoutSurface,
  type QuotaLayout,
  type QuotaRefreshMin,
  type ThemePref,
} from '../../lib/state';
import { useStore } from '../../lib/store';
import { downloadText } from '../../lib/download';
import { AnnouncementsPanel } from '../popups/AnnouncementsPanel';
import { ANNOUNCEMENTS, pendingAnnouncement, sortedAnnouncements, useSeenAnnouncements } from '../popups/announcements';
import { HeaderArt, setSeasonPreview, useDateSeason, useSeasonPreview } from '../../components/HeaderArt';
import { SeasonSketch } from '../../components/SeasonSketch';
import { RemindersSection } from './RemindersSection';
import { WidgetLab } from './WidgetLab';

type Panel = 'fx' | 'reminders' | 'widgets' | 'layouts' | 'announcements' | 'reset';
/** Deep links from other tabs (`setTab('settings', anchor)`) open the matching panel. */
const ANCHOR_PANEL: Record<string, Panel> = { fx: 'fx', reminders: 'reminders', 'widget-lab': 'widgets', layouts: 'layouts', announcements: 'announcements', reset: 'reset' };

export function SettingsTab() {
  const { pendingAnchor, clearAnchor } = useStore();
  const [panel, setPanel] = useState<Panel | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pendingAnchor) return;
    const p = ANCHOR_PANEL[pendingAnchor];
    if (p) setPanel(p);
    clearAnchor();
  }, [pendingAnchor, clearAnchor]);
  // Each panel opens at its top, like a pushed page.
  // Block body on purpose: newer browsers return a Promise from scrollIntoView, which must not reach React as a cleanup.
  useEffect(() => {
    topRef.current?.scrollIntoView({ block: 'start' });
  }, [panel]);

  const back = () => setPanel(null);
  return (
    <div ref={topRef} className="flex scroll-mt-3 flex-col gap-section px-page pt-3 pb-6">
      {panel === 'fx' ? (
        <FxSection onBack={back} />
      ) : panel === 'reminders' ? (
        <RemindersSection header={<PanelHeader title="提醒与日历" onBack={back} />} />
      ) : panel === 'widgets' ? (
        <WidgetLab header={(action) => <PanelHeader title="桌面小组件" onBack={back} action={action} />} />
      ) : panel === 'layouts' ? (
        <LayoutsPanel onBack={back} />
      ) : panel === 'announcements' ? (
        <AnnouncementsPanel header={<PanelHeader title="公告" onBack={back} />} />
      ) : panel === 'reset' ? (
        <ResetPanel onBack={back} />
      ) : (
        <>
          <PageHeader eyebrow="偏好与数据" title="设置" art={<HeaderArt page="settings" />} />
          <GeneralSection open={setPanel} />
          <FeaturesSection open={setPanel} />
          <DataSection open={setPanel} />
          <AboutSection />
        </>
      )}
    </div>
  );
}

/** Header of a pushed settings panel: back to the list, the panel title, an optional action. */
function PanelHeader({ title, onBack, action }: { title: string; onBack: () => void; action?: ReactNode }) {
  return (
    <PageHeader
      eyebrow={
        <button type="button" onClick={onBack} aria-label="返回设置" className="-ml-1 inline-flex h-6 items-center gap-0.5 text-fg-2 hover:text-fg">
          <ChevronLeft size={15} aria-hidden /> 设置
        </button>
      }
      title={title}
      action={action}
    />
  );
}

/* ---------- Everyday ---------- */

const THEME_LABEL: Record<ThemePref, string> = { system: '跟随系统', light: '浅色', dark: '深色' };
const SEASONS: Season[] = ['spring', 'summer', 'autumn', 'winter'];

const REFRESH_LABEL: Record<QuotaRefreshMin, string> = { 0: '仅打开/切回时', 5: '每 5 分钟', 15: '每 15 分钟', 30: '每 30 分钟' };

/** What the 显示样式 row says: 全部长条 / 全部卡片, or 自定义 with the pages that differ. */
function layoutsText(layouts: Record<LayoutSurface, QuotaLayout>): { value: string; detail: string } {
  const all = layoutsSummary(layouts);
  if (all !== 'mixed') return { value: `全部${LAYOUT_LABEL[all]}`, detail: '订阅、用量、概览与桌面小组件统一' };
  const list = (l: QuotaLayout) => LAYOUT_SURFACES.filter((s) => layouts[s] === l).map((s) => LAYOUT_SURFACE_LABEL[s]).join('、');
  return { value: '自定义', detail: `卡片：${list('cards')} · 长条：${list('bars')}` };
}

function GeneralSection({ open }: { open: (p: Panel) => void }) {
  const { settings, updateSettings, today } = useStore();
  const zones = useMemo(() => listTimeZones(), []);
  const ThemeIcon = settings.theme === 'dark' ? Moon : settings.theme === 'light' ? Sun : Monitor;
  const layouts = layoutsText(settings.layouts);
  const summary = layoutsSummary(settings.layouts);
  const LayoutIcon = summary === 'cards' ? CircleGauge : summary === 'bars' ? Rows3 : LayoutTemplate;
  const seasonPreview = useSeasonPreview();
  const dateSeason = useDateSeason();
  return (
    <section>
      <SectionHeader title="常用" />
      <Card>
        <Divided inset={60}>
          <ListRow
            icon={
              <IconTile>
                <Coins size={16} />
              </IconTile>
            }
            label="主币种"
            value={settings.displayCurrency}
            select={{
              ariaLabel: '主币种',
              value: settings.displayCurrency,
              onChange: (v) => updateSettings({ displayCurrency: v }),
              options: SUPPORTED_CURRENCIES.map((c) => ({ value: c, label: c })),
            }}
          />
          <ListRow
            icon={
              <IconTile>
                <Globe size={16} />
              </IconTile>
            }
            label="展示时区"
            detail={`${formatUtcOffset(settings.displayZone)} · 今天 ${fmtDate(today)}`}
            value={settings.displayZone.split('/').pop()?.replace(/_/g, ' ')}
            select={{
              ariaLabel: '展示时区',
              value: settings.displayZone,
              onChange: (v) => updateSettings({ displayZone: v }),
              options: zones.map((z) => ({ value: z, label: `${z} (${formatUtcOffset(z)})` })),
            }}
          />
          <ListRow
            icon={
              <IconTile>
                <ThemeIcon size={16} />
              </IconTile>
            }
            label="外观"
            value={THEME_LABEL[settings.theme]}
            select={{
              ariaLabel: '主题',
              value: settings.theme,
              onChange: (v) => updateSettings({ theme: v as ThemePref }),
              options: (Object.keys(THEME_LABEL) as ThemePref[]).map((k) => ({ value: k, label: THEME_LABEL[k] })),
            }}
          />
          <ListRow
            icon={
              <IconTile>
                <LayoutIcon size={16} />
              </IconTile>
            }
            label="显示样式"
            detail={layouts.detail}
            value={layouts.value}
            onClick={() => open('layouts')}
            chevron
          />
          <ListRow
            icon={
              <IconTile>
                <RefreshCw size={16} />
              </IconTile>
            }
            label="额度自动刷新"
            detail="定时刷新只在应用开着时；切回应用时距上次超过 1 分钟也会刷新"
            value={REFRESH_LABEL[settings.quotaAutoRefreshMin]}
            select={{
              ariaLabel: '额度自动刷新',
              value: String(settings.quotaAutoRefreshMin),
              onChange: (v) => updateSettings({ quotaAutoRefreshMin: Number(v) as QuotaRefreshMin }),
              options: QUOTA_REFRESH_MINUTES.map((m) => ({ value: String(m), label: REFRESH_LABEL[m] })),
            }}
          />
          <ListRow
            icon={
              <IconTile>
                <Palette size={16} />
              </IconTile>
            }
            label="头图季节"
            detail={seasonPreview ? '仅预览，重新打开后恢复跟随日期' : '按节气，随展示时区所在半球'}
            value={seasonPreview ? SEASON_LABEL[seasonPreview] : `跟随日期 · ${SEASON_LABEL[dateSeason]}`}
            select={{
              ariaLabel: '头图季节',
              value: seasonPreview ?? 'auto',
              onChange: (v) => setSeasonPreview(v === 'auto' ? null : (v as Season)),
              options: [{ value: 'auto', label: `跟随日期（${SEASON_LABEL[dateSeason]}）` }, ...SEASONS.map((s) => ({ value: s, label: SEASON_LABEL[s] }))],
            }}
          />
        </Divided>
      </Card>
      <p className="mt-2 px-1 text-micro leading-4 text-fg-3">展示时区只决定看板上的「今天」，不会改动任何订阅的账单日或账单时区。</p>
    </section>
  );
}

/* ---------- Layouts panel ---------- */

const SURFACE_DETAIL: Record<LayoutSurface, string> = {
  today: '「套餐额度」卡片',
  subs: '订阅列表',
  usage: '「剩余额度」各套餐',
  widgets: '「额度」小组件 2×2 / 2×4',
};

/** Bars or cards for each page, with a shortcut to set all four at once. */
function LayoutsPanel({ onBack }: { onBack: () => void }) {
  const { settings, updateSettings } = useStore();
  const layouts = settings.layouts;
  const summary = layoutsSummary(layouts);
  const setAll = (l: QuotaLayout) => updateSettings({ layouts: { today: l, subs: l, usage: l, widgets: l } });
  return (
    <>
      <PanelHeader title="显示样式" onBack={onBack} />
      <section>
        <SectionHeader title="一键设置" meta={summary === 'mixed' ? '当前：自定义' : `当前：全部${LAYOUT_LABEL[summary]}`} />
        <div role="group" aria-label="一键设置全部界面" className="grid grid-cols-2 gap-2.5">
          {(['bars', 'cards'] as const).map((l) => {
            const on = summary === l;
            const Icon = l === 'bars' ? Rows3 : CircleGauge;
            return (
              <button
                key={l}
                type="button"
                aria-pressed={on}
                onClick={() => setAll(l)}
                className={cx(
                  'flex min-w-0 items-center gap-2.5 rounded-lg border p-3 text-left transition-colors',
                  on ? 'border-fg bg-surface text-fg shadow-card' : 'border-line bg-surface text-fg-2 hover:border-line-strong',
                )}
              >
                <Icon size={18} className="shrink-0" aria-hidden />
                <span className="min-w-0">
                  <span className="block text-body font-medium">全部{LAYOUT_LABEL[l]}</span>
                  <span className="block truncate text-micro text-fg-3">{l === 'bars' ? '单列列表 + 进度条' : '两列卡片 + 圆环'}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <section>
        <SectionHeader title="按界面" />
        <Card>
          <Divided inset={16}>
            {LAYOUT_SURFACES.map((s) => (
              <div key={s} className="flex min-h-[52px] items-center gap-3 px-card py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body text-fg">{LAYOUT_SURFACE_LABEL[s]}</p>
                  <p className="truncate text-caption text-fg-3">{SURFACE_DETAIL[s]}</p>
                </div>
                <Segmented<QuotaLayout>
                  label={`${LAYOUT_SURFACE_LABEL[s]}显示样式`}
                  size="sm"
                  value={layouts[s]}
                  onChange={(v) => updateSettings({ layouts: { ...layouts, [s]: v } })}
                  options={[
                    { value: 'bars', label: '长条' },
                    { value: 'cards', label: '卡片' },
                  ]}
                  className="w-[116px] shrink-0"
                />
              </div>
            ))}
          </Divided>
        </Card>
        <p className="mt-2 px-1 text-micro leading-4 text-fg-3">只是这台设备上的显示偏好，不进备份。</p>
      </section>
    </>
  );
}

/* ---------- Panels index ---------- */

function FeaturesSection({ open }: { open: (p: Panel) => void }) {
  const { data, settings } = useStore();
  const missing = useMissingRates();
  const notify = useNotificationPref();
  const scheduled = data.reminders.filter((r) => r.status !== 'canceled').length;
  const latest = sortedAnnouncements()[0];
  const unseen = pendingAnnouncement(useSeenAnnouncements()) !== null;
  return (
    <section>
      <SectionHeader title="功能" />
      <Card>
        <Divided inset={60}>
          <ListRow
            onClick={() => open('fx')}
            chevron
            icon={
              <IconTile tone={missing.length ? 'warning' : 'neutral'}>
                <ArrowLeftRight size={15} />
              </IconTile>
            }
            label="手动汇率"
            detail={`${data.fxRates.length} 条`}
            value={missing.length > 0 ? <Badge tone="warning">缺 {missing.map((c) => `${c}→${settings.displayCurrency}`).join('、')}</Badge> : undefined}
          />
          <ListRow
            onClick={() => open('reminders')}
            chevron
            icon={
              <IconTile>
                <BellRing size={16} />
              </IconTile>
            }
            label="提醒与日历"
            detail={`${scheduled} 条排程 · 可导出 .ics`}
            value={notify.active ? '通知已开' : '通知未开'}
          />
          <ListRow
            onClick={() => open('widgets')}
            chevron
            icon={
              <IconTile>
                <LayoutGrid size={16} />
              </IconTile>
            }
            label="桌面小组件"
            detail={`2×1 / 2×2 / 2×4 · 快照 #${data.widgetSnapshot?.snapshotRev ?? 0}`}
            value={`${settings.widgets.length} 个`}
          />
          <ListRow
            onClick={() => open('announcements')}
            chevron
            icon={
              <IconTile>
                <Megaphone size={16} />
              </IconTile>
            }
            label="公告"
            detail={latest ? `${ANNOUNCEMENTS.length} 条 · 最新 ${fmtDate(latest.date)} · 弹窗模板预览` : '弹窗模板预览'}
            value={unseen ? <Badge tone="info">新</Badge> : undefined}
          />
        </Divided>
      </Card>
    </section>
  );
}

/* ---------- FX ---------- */

function FxSection({ onBack }: { onBack: () => void }) {
  const { data, settings, today } = useStore();
  const actions = useActions();
  const missing = useMissingRates();
  const [editing, setEditing] = useState<{ rate: FxRate | null; base?: string } | null>(null);
  const sorted = useMemo(
    () => [...data.fxRates].sort((a, b) => a.baseCurrency.localeCompare(b.baseCurrency) || a.quoteCurrency.localeCompare(b.quoteCurrency) || b.effectiveDate.localeCompare(a.effectiveDate)),
    [data.fxRates],
  );

  return (
    <>
      <PanelHeader
        title="手动汇率"
        onBack={onBack}
        action={
          <Button size="sm" variant="ghost" onClick={() => setEditing({ rate: null })}>
            <Plus size={14} aria-hidden /> 添加
          </Button>
        }
      />
      <Card>
        {missing.length > 0 && (
          <div className="p-3 pb-0">
            <Notice
              action={
                <button type="button" className="shrink-0 font-medium underline underline-offset-2" onClick={() => setEditing({ rate: null, base: missing[0] })}>
                  添加
                </button>
              }
            >
              缺少 {missing.map((c) => `${c}→${settings.displayCurrency}`).join('、')}，相关金额不会被合计。
            </Notice>
          </div>
        )}
        {sorted.length === 0 ? (
          <p className="px-card py-4 text-caption text-fg-3">还没有汇率。只使用主币种时无需添加。</p>
        ) : (
          <Divided inset={60}>
            {sorted.map((r) => {
              const latest = sorted.find((x) => x.baseCurrency === r.baseCurrency && x.quoteCurrency === r.quoteCurrency && x.effectiveDate <= today) === r;
              const future = r.effectiveDate > today;
              return (
                <ListRow
                  key={fxKey(r)}
                  onClick={() => setEditing({ rate: r })}
                  chevron
                  icon={
                    <IconTile tone={latest ? 'info' : 'neutral'}>
                      <ArrowLeftRight size={15} />
                    </IconTile>
                  }
                  label={
                    <span className="num">
                      {r.baseCurrency} <span className="text-fg-3">→</span> {r.quoteCurrency}
                    </span>
                  }
                  detail={`${future ? '将于' : '自'} ${fmtDate(r.effectiveDate, today)} ${future ? '生效' : '起'}${latest ? ' · 使用中' : future ? '' : ' · 已被更新'}`}
                  value={<span className={cx('num text-[17px] font-semibold', latest ? 'text-fg' : 'text-fg-3')}>{r.rateDecimalStr}</span>}
                />
              );
            })}
          </Divided>
        )}
        <p className="border-t border-line px-card py-2 text-micro text-fg-3">只使用正向汇率（基准 → 报价），不会自动取倒数推算反向汇率。</p>
      </Card>
      <FxSheet
        state={editing}
        onClose={() => setEditing(null)}
        onSave={(rate, prev) => actions.upsertFx(rate, prev)}
        onDelete={(key) => actions.deleteFx(key)}
      />
      <p className="-mt-3 px-1 text-micro leading-4 text-fg-3">预计扣款按这里的汇率折算到主币种；缺汇率的金额分币种列出，不会被合计。</p>
    </>
  );
}

function FxSheet({
  state,
  onClose,
  onSave,
  onDelete,
}: {
  state: { rate: FxRate | null; base?: string } | null;
  onClose: () => void;
  onSave: (r: FxRate, previousKey?: string) => void;
  onDelete: (key: string) => void;
}) {
  const { settings, today } = useStore();
  const [base, setBase] = useState('USD');
  const [quote, setQuote] = useState('CNY');
  const [rate, setRate] = useState('');
  const [date, setDate] = useState(today);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!state) return;
    setBase(state.rate?.baseCurrency ?? state.base ?? 'USD');
    setQuote(state.rate?.quoteCurrency ?? settings.displayCurrency);
    setRate(state.rate?.rateDecimalStr ?? '');
    setDate(state.rate?.effectiveDate ?? today);
    setErrors({});
  }, [state, settings.displayCurrency, today]);

  const currencies = [...new Set([...SUPPORTED_CURRENCIES, base, quote])];
  const submit = () => {
    const r: FxRate = { baseCurrency: base, quoteCurrency: quote, rateDecimalStr: rate.trim(), effectiveDate: date, source: 'manual' };
    const errs: Record<string, string> = {};
    for (const i of validateFxRate(r)) errs[i.path.split('.').pop()!] ??= i.message;
    setErrors(errs);
    if (Object.keys(errs).length) return;
    onSave(r, state?.rate ? fxKey(state.rate) : undefined);
    onClose();
  };

  return (
    <Sheet
      open={!!state}
      onClose={onClose}
      title={state?.rate ? '编辑汇率' : '添加汇率'}
      footer={
        <div className="flex gap-2">
          {state?.rate && (
            <Button
              variant="danger"
              onClick={() => {
                onDelete(fxKey(state.rate!));
                onClose();
              }}
            >
              删除
            </Button>
          )}
          <Button variant="primary" block onClick={submit}>
            保存
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2">
          <Field label="基准币种" htmlFor="fx-base" error={errors.baseCurrency}>
            <Select id="fx-base" value={base} onChange={(e) => setBase(e.target.value)}>
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
          <Field label="报价币种" htmlFor="fx-quote" error={errors.quoteCurrency}>
            <Select id="fx-quote" value={quote} onChange={(e) => setQuote(e.target.value)}>
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={`1 ${base} 等于多少 ${quote}`} htmlFor="fx-rate" error={errors.rateDecimalStr} hint="以十进制字符串保存，换算使用定点整数运算。">
          <TextInput id="fx-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="7.25" className="num" invalid={!!errors.rateDecimalStr} />
        </Field>
        <Field label="生效日期" htmlFor="fx-date" error={errors.effectiveDate}>
          <TextInput id="fx-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="num" />
        </Field>
      </div>
    </Sheet>
  );
}

/* ---------- Data ---------- */

function DataSection({ open }: { open: (p: Panel) => void }) {
  const { data, settings, repoKind, importBundle, toast } = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ bundle: BackupBundle; warnings: string[] } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);

  const exportBackup = () => {
    const bundle = createBackup({
      displayCurrency: settings.displayCurrency,
      displayZone: settings.displayZone,
      subscriptions: data.subscriptions,
      terms: data.terms,
      fxRates: data.fxRates,
      payments: data.payments,
    });
    downloadText(`subpulse-backup-${bundle.exportedAtUtc.slice(0, 10)}.json`, serializeBackup(bundle), 'application/json');
    toast('已导出备份（不含任何密钥）', 'positive');
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setErrors([]);
    const text = await file.text();
    const r = parseBackup(text);
    if (fileRef.current) fileRef.current.value = '';
    if (!r.ok) {
      setErrors(r.errors.slice(0, 6).map((e) => `${e.path}：${e.message}`));
      return;
    }
    setPending({ bundle: r.bundle, warnings: r.warnings });
  };

  const live = data.subscriptions.filter((s) => !s.deletedAtUtc).length;

  return (
    <section>
      <SectionHeader title="数据" meta={repoKind === 'indexeddb' ? 'IndexedDB' : repoKind === 'localstorage' ? 'localStorage' : repoKind === 'memory' ? '仅内存' : ''} />
      <Card>
        <Divided inset={60}>
          <ListRow
            onClick={exportBackup}
            icon={
              <IconTile>
                <Download size={16} />
              </IconTile>
            }
            label="导出 JSON 备份"
            detail={`${live} 个订阅 · ${data.payments.length} 条实付 · 不含任何密钥`}
          />
          <ListRow
            onClick={() => fileRef.current?.click()}
            icon={
              <IconTile>
                <Upload size={16} />
              </IconTile>
            }
            label="从备份恢复"
            detail="校验通过后替换订阅、价格版本、汇率与实付记录"
          />
          <ListRow
            onClick={() => open('reset')}
            chevron
            icon={
              <IconTile>
                <Trash2 size={16} />
              </IconTile>
            }
            label="重置与清空"
            detail="恢复示例数据，或删除本机全部订阅"
          />
        </Divided>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => onFile(e.target.files?.[0])} />
      </Card>
      {errors.length > 0 && (
        <div className="mt-2">
          <Notice tone="danger">
            <p className="font-medium">备份校验未通过，未做任何修改：</p>
            <ul className="mt-1 list-disc pl-4">
              {errors.map((e) => (
                <li key={e} className="break-all">
                  {e}
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}

      <ConfirmSheet
        open={!!pending}
        onClose={() => setPending(null)}
        title="从备份恢复？"
        confirmLabel="替换当前数据"
        danger
        onConfirm={() => {
          if (pending) {
            importBundle(pending.bundle);
            toast(`已恢复 ${pending.bundle.subscriptions.length} 个订阅`, 'positive');
          }
        }}
        body={
          pending && (
            <div className="flex flex-col gap-2">
              <p className="num">
                备份导出于 {pending.bundle.exportedAtUtc.slice(0, 10)}：{pending.bundle.subscriptions.length} 个订阅、{pending.bundle.terms.length} 条价格版本、{pending.bundle.fxRates.length} 条汇率、{pending.bundle.payments?.length ?? 0} 条实付记录。
              </p>
              <p>主币种 {pending.bundle.displayCurrency} · 展示时区 {pending.bundle.displayZone}</p>
              <p>当前设备上的订阅数据将被替换。</p>
              {pending.warnings.map((w) => (
                <Notice key={w}>{w}</Notice>
              ))}
            </div>
          )
        }
      />
    </section>
  );
}

function ResetPanel({ onBack }: { onBack: () => void }) {
  const { resetToSample, clearAll, toast } = useStore();
  const [confirm, setConfirm] = useState<'reset' | 'clear' | null>(null);
  return (
    <>
      <PanelHeader title="重置与清空" onBack={onBack} />
      <section>
        <Card>
          <Divided inset={60}>
            <ListRow
              onClick={() => setConfirm('reset')}
              icon={
                <IconTile>
                  <RefreshCw size={16} />
                </IconTile>
              }
              label="重置为示例数据"
              detail="替换为一组演示订阅，可随时再清空"
            />
            <ListRow
              onClick={() => setConfirm('clear')}
              icon={
                <IconTile tone="danger">
                  <Trash2 size={16} />
                </IconTile>
              }
              label="清空全部订阅"
              detail="删除本机所有订阅、价格版本、汇率与实付记录"
              danger
            />
          </Divided>
        </Card>
        <p className="mt-2 px-1 text-micro leading-4 text-fg-3">两者都无法撤销，建议先在「设置 → 数据」导出备份。</p>
      </section>
      <ConfirmSheet
        open={confirm === 'reset'}
        onClose={() => setConfirm(null)}
        title="重置为示例数据？"
        body="当前订阅、价格版本、汇率、实付记录和用量认领会被示例数据替换。建议先导出备份。"
        confirmLabel="重置"
        danger
        onConfirm={() => {
          resetToSample();
          toast('已重置为示例数据');
          onBack();
        }}
      />
      <ConfirmSheet
        open={confirm === 'clear'}
        onClose={() => setConfirm(null)}
        title="清空全部订阅？"
        body="将删除本机上的所有订阅、价格版本、汇率和实付记录，无法撤销。建议先导出备份。"
        confirmLabel="清空"
        danger
        onConfirm={() => {
          clearAll();
          toast('已清空');
          onBack();
        }}
      />
    </>
  );
}

function AboutSection() {
  return (
    <div className="relative flex flex-col items-center gap-2 pt-2 pb-[92px] text-center">
      {/* The season's line sketch as a faint backdrop, sitting on the bottom edge so its ground / water lines run below the text. */}
      <SeasonSketch className="pointer-events-none absolute bottom-0 left-1/2 w-[280px] max-w-full -translate-x-1/2 opacity-40" />
      <img src="/icon.svg" alt="" className="relative h-10 w-10 rounded-[11px]" />
      <p className="relative text-caption font-semibold text-fg-2">SubPulse 0.1</p>
      <p className="relative max-w-[280px] text-micro leading-4 text-fg-3">数据只保存在本机，离线可用。「预计扣款」由订阅推算；「已记录实付」只来自你确认过的扣款。</p>
    </div>
  );
}
