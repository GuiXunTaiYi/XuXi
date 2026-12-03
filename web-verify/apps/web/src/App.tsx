import { withStaleness, type WidgetSnapshot } from '@subpulse/core';
import { Activity, Layers, LayoutDashboard, Monitor, Moon, Settings2, Smartphone, Sun, LayoutGrid } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { WIDGET_STYLES } from './components/WidgetPreview';
import { WidgetHome } from './components/WidgetHome';
import { Segmented, SheetRootContext } from './components/ui';
import { PopupHost } from './features/popups/PopupHost';
import { SettingsTab } from './features/settings/SettingsTab';
import { SubsTab } from './features/subs/SubsTab';
import { TodayTab } from './features/today/TodayTab';
import { UsageTab } from './features/usage/UsageTab';
import { cx } from './lib/format';
import { useDashboard } from './lib/selectors';
import type { FrameMode, TabKey } from './lib/state';
import { useStore } from './lib/store';

const TABS: Array<{ key: TabKey; label: string; icon: typeof Activity }> = [
  { key: 'today', label: '概览', icon: LayoutDashboard },
  { key: 'subs', label: '订阅', icon: Layers },
  { key: 'usage', label: '用量', icon: Activity },
  { key: 'settings', label: '设置', icon: Settings2 },
];

function useMediaQuery(q: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setMatch(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return match;
}

export function App() {
  const { ready, settings, updateSettings } = useStore();
  const desktop = useMediaQuery('(min-width: 720px) and (min-height: 560px)');

  if (!ready) return <div className="h-full bg-canvas" aria-busy="true" />;

  if (!desktop) {
    return (
      <div className="h-dvh">
        <AppScreen />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-backdrop">
      <DesktopToolbar mode={settings.frameMode} onMode={(m) => updateSettings({ frameMode: m })} />
      <div className="min-h-0 flex-1">
        {settings.frameMode === 'phone' && <PhoneFrame />}
        {settings.frameMode === 'full' && (
          <div className="h-full border-t border-line">
            <AppScreen wide />
          </div>
        )}
        {settings.frameMode === 'widgets' && <WidgetBoard />}
      </div>
    </div>
  );
}

/* ---------- Desktop chrome ---------- */

function DesktopToolbar({ mode, onMode }: { mode: FrameMode; onMode: (m: FrameMode) => void }) {
  const { settings, updateSettings } = useStore();
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  return (
    <div className="flex h-14 shrink-0 items-center justify-between gap-4 px-5">
      <div className="flex items-center gap-2">
        <img src="/icon.svg" alt="" className="h-6 w-6 rounded-[6px]" />
        <span className="text-card text-fg">SubPulse</span>
        <span className="text-caption text-fg-3">预览</span>
      </div>
      <Segmented<FrameMode>
        label="预览模式"
        value={mode}
        onChange={onMode}
        className="w-[340px]"
        options={[
          { value: 'phone', label: (<><Smartphone size={13} aria-hidden /> 手机画布</>) },
          { value: 'full', label: (<><Monitor size={13} aria-hidden /> 全宽</>) },
          { value: 'widgets', label: (<><LayoutGrid size={13} aria-hidden /> 桌面小组件</>) },
        ]}
      />
      <button
        type="button"
        onClick={() => updateSettings({ theme: dark ? 'light' : 'dark' })}
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-caption text-fg-2 hover:bg-subtle hover:text-fg"
        aria-label="切换浅色/深色"
        title={settings.theme === 'system' ? '当前跟随系统' : undefined}
      >
        {dark ? <Sun size={14} aria-hidden /> : <Moon size={14} aria-hidden />}
        {dark ? '浅色' : '深色'}
      </button>
    </div>
  );
}

/** 390×844 device, scaled down only when the window is too short. */
function PhoneFrame() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight - 32;
      setScale(Math.min(1, h / (844 + 20)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={hostRef} className="flex h-full items-start justify-center overflow-hidden pt-2">
      <div style={{ transform: `scale(${scale})`, transformOrigin: 'top center' }}>
        <div className="rounded-[58px] bg-device p-[10px] shadow-device">
          <div
            className="relative overflow-hidden rounded-device bg-canvas"
            style={{ width: 'var(--sp-layout-viewport-width)', height: 'var(--sp-layout-viewport-height)' }}
          >
            <AppScreen inDevice />
          </div>
        </div>
      </div>
    </div>
  );
}

function WidgetBoard() {
  const { data, nowMs, settings } = useStore();
  const [stale, setStale] = useState(false);
  const snap = data.widgetSnapshot;
  if (!snap) return null;
  const age = (s: WidgetSnapshot) => (stale ? withStaleness({ ...s, asOfUtc: new Date(Date.parse(s.asOfUtc) - 86_400_000).toISOString() }, nowMs) : withStaleness(s, nowMs));
  const shown = age(snap);
  const used = new Set(settings.widgets.map((w) => w.style));
  return (
    <div className="thin-scrollbar h-full overflow-auto px-6 pb-10">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-4">
        <div className="flex items-center justify-between pt-2">
          <p className="text-caption text-fg-3">
            快照 #{snap.snapshotRev} · 全部样式 · 浅色 / 深色并排
          </p>
          <label className="inline-flex cursor-pointer items-center gap-2 text-caption text-fg-2">
            <input type="checkbox" checked={stale} onChange={(e) => setStale(e.target.checked)} className="accent-current" />
            模拟过期（快照停留在 24 小时前）
          </label>
        </div>
        {settings.widgets.length > 0 && (
          <section className="flex flex-col gap-2">
            <div className="flex items-baseline gap-3 px-1">
              <p className="text-card text-fg">我的小组件</p>
              <p className="text-micro text-fg-3">在「设置 → 桌面小组件」里添加、编辑和排序</p>
            </div>
            <div className="flex flex-wrap gap-4">
              {(['light', 'dark'] as const).map((t) => (
                <div key={t} data-theme={t} className="rounded-xl bg-canvas p-4">
                  <WidgetHome widgets={settings.widgets} data={data} show={age} quotaLayout={settings.layouts.widgets} label={`我的小组件（${t === 'light' ? '浅色' : '深色'}）`} />
                </div>
              ))}
            </div>
          </section>
        )}
        {WIDGET_STYLES.map((w) => (
          <section key={w.key} className="flex flex-col gap-2">
            <div className="flex items-baseline gap-3 px-1">
              <p className={cx('text-card', used.has(w.key) ? 'text-fg' : 'text-fg-2')}>{w.name}</p>
              <p className="text-micro text-fg-3">{w.description}</p>
            </div>
            <div className="flex flex-wrap gap-4">
              {(['light', 'dark'] as const).map((t) => (
                <div key={t} data-theme={t} className="flex items-center gap-3 rounded-xl bg-canvas p-4">
                  <w.Compact snapshot={shown} quotaLayout={settings.layouts.widgets} />
                  <w.Small snapshot={shown} quotaLayout={settings.layouts.widgets} />
                  <w.Medium snapshot={shown} quotaLayout={settings.layouts.widgets} />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/* ---------- The app itself ---------- */

function AppScreen({ inDevice, wide }: { inDevice?: boolean; wide?: boolean }) {
  const { tab, setTab, toasts, storageIssue } = useStore();
  const { queue } = useDashboard();
  const pending = queue.filter((e) => e.needsAction).length;
  const [sheetRoot, setSheetRoot] = useState<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  return (
    <SheetRootContext.Provider value={sheetRoot}>
      <div className="relative flex h-full flex-col overflow-hidden bg-canvas text-fg">
        {inDevice && <div className="h-3 shrink-0" aria-hidden />}
        {storageIssue && (
          <div role="alert" className="shrink-0 bg-danger-bg px-page py-2 text-caption text-danger">
            {storageIssue}
          </div>
        )}
        <main ref={scrollRef} className="thin-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <div className={cx('mx-auto w-full', wide && 'max-w-[var(--sp-layout-full-width-max)]')}>
            {tab === 'today' && <TodayTab />}
            {tab === 'subs' && <SubsTab />}
            {tab === 'usage' && <UsageTab />}
            {tab === 'settings' && <SettingsTab />}
          </div>
        </main>

        <nav
          aria-label="主导航"
          className="flex shrink-0 border-t border-line bg-surface/95 backdrop-blur-sm"
          style={{ height: `calc(var(--sp-layout-tab-bar-height) + ${inDevice ? '14px' : 'env(safe-area-inset-bottom)'})`, paddingBottom: inDevice ? 14 : 'env(safe-area-inset-bottom)' }}
        >
          <div className={cx('mx-auto flex w-full', wide && 'max-w-[var(--sp-layout-full-width-max)]')}>
            {TABS.map(({ key, label, icon: Icon }) => {
              const active = tab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  aria-current={active ? 'page' : undefined}
                  className={cx('relative flex flex-1 flex-col items-center justify-center gap-1 transition-colors', active ? 'text-fg' : 'text-fg-3 hover:text-fg-2')}
                >
                  <Icon size={21} strokeWidth={active ? 2.1 : 1.7} aria-hidden />
                  <span className="text-micro">{label}</span>
                  {key === 'today' && pending > 0 && (
                    <span className="num absolute top-2 left-[calc(50%+6px)] inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warn px-1 text-[10px] leading-none font-semibold text-surface">
                      {pending}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--sp-layout-tab-bar-height)+24px)] z-50 flex flex-col items-center gap-2 px-page" aria-live="polite">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={cx(
                'animate-toast-in rounded-full px-4 py-2 text-caption font-medium shadow-sheet',
                t.tone === 'danger' ? 'bg-danger text-surface' : 'bg-accent text-on-accent',
              )}
            >
              {t.message}
            </div>
          ))}
        </div>

        <div ref={setSheetRoot} className="contents" />
        <PopupHost />
      </div>
    </SheetRootContext.Provider>
  );
}
