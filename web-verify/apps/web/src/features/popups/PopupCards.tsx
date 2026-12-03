import { Bell, CalendarDays, ExternalLink, Gauge, LayoutGrid, Settings, ShieldCheck, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, IconButton, IconTile, ProgressBar } from '../../components/ui';
import { fmtDate } from '../../lib/format';
import type { Announcement, AnnouncementIcon } from './announcements';

/*
 * The two popup templates. Same card, same button language: the filled button
 * is the main thing to do, the outlined one the alternative.
 */

export interface PopupAction {
  label: string;
  onClick: () => void;
  /** Opens a link in a new tab (e.g. the provider's cancel page). */
  href?: string;
}

function ActionButton({ a, variant }: { a: PopupAction; variant: 'primary' | 'secondary' }) {
  if (a.href) {
    return (
      <a
        href={a.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={a.onClick}
        className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-accent px-4 text-body font-medium text-on-accent transition-opacity hover:opacity-90"
      >
        {a.label} <ExternalLink size={14} aria-hidden />
      </a>
    );
  }
  return (
    <Button variant={variant} block onClick={a.onClick}>
      {a.label}
    </Button>
  );
}

export function ReminderCard({
  titleId,
  icon,
  tone,
  eyebrow,
  title,
  detail,
  bar,
  primary,
  secondary,
  onSnooze,
  position,
  onClose,
}: {
  titleId: string;
  icon: ReactNode;
  tone: 'warning' | 'danger' | 'neutral';
  eyebrow: string;
  title: string;
  detail: string;
  bar?: { value: number; tone: 'warning' | 'danger' | 'neutral' };
  primary: PopupAction;
  secondary: PopupAction;
  onSnooze?: () => void;
  position?: string;
  onClose: () => void;
}) {
  return (
    <>
      <div className="flex items-center gap-2.5">
        <IconTile tone={tone}>{icon}</IconTile>
        <span className="num min-w-0 flex-1 truncate text-caption text-fg-2">{eyebrow}</span>
        <IconButton label="关闭" onClick={onClose} className="-mr-2">
          <X size={18} />
        </IconButton>
      </div>
      <h2 id={titleId} className="mt-3 text-[19px] leading-7 font-semibold tracking-tight text-fg">
        {title}
      </h2>
      {bar && (
        <div className="mt-2">
          <ProgressBar value={bar.value} tone={bar.tone} />
        </div>
      )}
      <p className="num mt-1.5 text-body text-fg-2">{detail}</p>
      <div className="mt-5 flex gap-2">
        <ActionButton a={primary} variant="primary" />
        <ActionButton a={secondary} variant="secondary" />
      </div>
      {(onSnooze || position) && (
        <div className="mt-3 flex items-center justify-between text-caption text-fg-3">
          {onSnooze ? (
            <button type="button" onClick={onSnooze} className="-my-1 py-1 hover:text-fg-2">
              明天再提醒
            </button>
          ) : (
            <span />
          )}
          {position && <span className="num">{position}</span>}
        </div>
      )}
    </>
  );
}

const ANNOUNCEMENT_ICON: Record<AnnouncementIcon, typeof Bell> = {
  gauge: Gauge,
  widgets: LayoutGrid,
  bell: Bell,
  calendar: CalendarDays,
  settings: Settings,
  shield: ShieldCheck,
};

export function AnnouncementCard({
  titleId,
  a,
  onPrimary,
  onSecondary,
  onClose,
}: {
  titleId: string;
  a: Announcement;
  onPrimary: () => void;
  onSecondary: () => void;
  /** What's-new only: an important notice is answered with a button. */
  onClose?: () => void;
}) {
  const important = a.kind === 'important';
  return (
    <>
      <div className="flex items-center gap-2">
        {important && <span className="rounded-sm bg-warn-bg px-2 py-0.5 text-micro font-semibold text-warn">重要</span>}
        <span className="num min-w-0 flex-1 truncate text-caption text-fg-2">
          {important ? fmtDate(a.date) : ['新功能', a.version && `v${a.version}`, fmtDate(a.date)].filter(Boolean).join(' · ')}
        </span>
        {onClose && (
          <IconButton label="关闭" onClick={onClose} className="-mr-2">
            <X size={18} />
          </IconButton>
        )}
      </div>
      <h2 id={titleId} className="mt-2 text-[21px] leading-7 font-semibold tracking-tight text-fg">
        {a.title}
      </h2>
      {a.summary && <p className="mt-1 text-body text-fg-2">{a.summary}</p>}
      {a.body && <p className="mt-2 text-body leading-6 text-fg-2">{a.body}</p>}
      {a.items && a.items.length > 0 && (
        <ul className="mt-4 flex flex-col gap-3">
          {a.items.slice(0, 3).map((it) => {
            const Icon = ANNOUNCEMENT_ICON[it.icon];
            return (
              <li key={it.title} className="flex gap-3">
                <IconTile>
                  <Icon size={16} />
                </IconTile>
                <div className="min-w-0">
                  <p className="text-body font-medium text-fg">{it.title}</p>
                  <p className="text-caption text-fg-2">{it.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {important && <p className="mt-3 text-caption text-fg-3">此公告只显示一次，之后可在「设置 → 公告」里再看。</p>}
      {/* Grid for the stacked layout: a block Button is flex-1, which would collapse its height in a column. */}
      <div className={important ? 'mt-5 grid gap-2' : 'mt-5 flex gap-2'}>
        <Button variant="primary" block onClick={onPrimary}>
          {a.primary.label}
        </Button>
        <Button variant="secondary" block onClick={onSecondary}>
          {a.secondaryLabel}
        </Button>
      </div>
    </>
  );
}
