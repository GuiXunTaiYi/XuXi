import { ChevronRight, X } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../lib/format';

/* ---------- Card ---------- */

export function Card({ children, className, as: As = 'section', ...rest }: { children: ReactNode; className?: string; as?: 'section' | 'div' | 'article'; id?: string }) {
  return (
    <As className={cx('rounded-lg border border-line bg-surface shadow-card', className)} {...rest}>
      {children}
    </As>
  );
}

export function SectionHeader({ title, meta, action }: { title: ReactNode; meta?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-end justify-between gap-3 px-1">
      <div className="flex items-baseline gap-2">
        <h2 className="text-card text-fg">{title}</h2>
        {meta && <span className="text-caption text-fg-3 num">{meta}</span>}
      </div>
      {action}
    </div>
  );
}

/* ---------- Badge ---------- */

export type Tone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info' | 'outline';

const TONE: Record<Tone, string> = {
  neutral: 'bg-subtle text-fg-2',
  positive: 'bg-pos-bg text-pos',
  warning: 'bg-warn-bg text-warn',
  danger: 'bg-danger-bg text-danger',
  info: 'bg-info-bg text-info',
  outline: 'border border-line text-fg-2',
};

export function Badge({ tone = 'neutral', children, icon, className }: { tone?: Tone; children: ReactNode; icon?: ReactNode; className?: string }) {
  return (
    <span className={cx('inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-micro whitespace-nowrap', TONE[tone], className)}>
      {icon}
      {children}
    </span>
  );
}

/* ---------- Buttons ---------- */

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANT: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:opacity-90',
  secondary: 'bg-subtle text-fg hover:bg-line',
  ghost: 'text-fg-2 hover:bg-subtle',
  danger: 'bg-danger-bg text-danger hover:opacity-90',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  block,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; block?: boolean }) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-[opacity,background-color] duration-100 disabled:cursor-not-allowed disabled:opacity-40',
        size === 'sm' ? 'h-8 px-3 text-caption' : 'h-11 px-4 text-body',
        // A block button fills the leftover space in a row; others keep their natural width.
        block ? 'w-full min-w-0 flex-1' : 'shrink-0',
        VARIANT[variant],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx('inline-flex h-9 w-9 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-subtle hover:text-fg', className)}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ---------- Segmented control ---------- */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  label,
  className,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; title?: string }>;
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  label: string;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('flex rounded-md bg-subtle p-0.5', className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={cx(
              'flex min-w-0 flex-1 items-center justify-center gap-1 rounded-[7px] px-2 font-medium whitespace-nowrap transition-colors',
              size === 'sm' ? 'h-7 text-micro' : 'h-8 text-caption',
              active ? 'bg-surface text-fg shadow-card' : 'text-fg-2 hover:text-fg',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- Chips ---------- */

export function Chip({ active, children, onClick, className }: { active?: boolean; children: ReactNode; onClick?: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-caption whitespace-nowrap transition-colors',
        active ? 'border-accent bg-accent text-on-accent' : 'border-line bg-surface text-fg-2 hover:border-line-strong',
        className,
      )}
    >
      {children}
    </button>
  );
}

/* ---------- Form fields ---------- */

export function Field({ label, hint, error, children, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-caption text-fg-2">
        {label}
      </label>
      {children}
      {error ? <p className="text-caption text-danger">{error}</p> : hint ? <p className="text-caption text-fg-3">{hint}</p> : null}
    </div>
  );
}

const INPUT = 'h-11 w-full min-w-0 rounded-md border border-line bg-surface px-3 text-body text-fg placeholder:text-fg-3 focus:border-line-strong focus:outline-none';

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  const { invalid, className, ...rest } = props;
  return <input {...rest} aria-invalid={invalid || undefined} className={cx(INPUT, invalid && 'border-danger', className)} />;
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  const { invalid, className, children, ...rest } = props;
  return (
    <select {...rest} aria-invalid={invalid || undefined} className={cx(INPUT, 'appearance-none bg-[length:12px] pr-8', invalid && 'border-danger', className)} style={{ backgroundImage: 'none' }}>
      {children}
    </select>
  );
}

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { className, ...rest } = props;
  return <textarea {...rest} className={cx(INPUT, 'h-auto min-h-[76px] py-2.5', className)} />;
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-body text-fg">
          {label}
        </label>
        {description && <p className="text-caption text-fg-3">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx('relative h-[26px] w-[44px] shrink-0 rounded-full transition-colors', checked ? 'bg-accent' : 'bg-line-strong')}
      >
        <span className={cx('absolute top-[3px] left-0 h-5 w-5 rounded-full bg-surface shadow-card transition-transform', checked ? 'translate-x-[21px]' : 'translate-x-[3px]')} />
      </button>
    </div>
  );
}

/* ---------- Rows ---------- */

export function Row({ children, onClick, className, chevron }: { children: ReactNode; onClick?: () => void; className?: string; chevron?: boolean }) {
  const inner = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-3">{children}</div>
      {chevron && <ChevronRight size={16} className="shrink-0 text-fg-3" aria-hidden />}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className={cx('flex w-full items-center gap-2 px-card py-3 text-left transition-colors hover:bg-subtle/60', className)}>
      {inner}
    </button>
  ) : (
    <div className={cx('flex w-full items-center gap-2 px-card py-3', className)}>{inner}</div>
  );
}

/** Rows separated by hairlines; `inset` (px) starts the line at the text column. */
export function Divided({ children, className, inset }: { children: ReactNode; className?: string; inset?: number }) {
  if (inset === undefined) return <div className={cx('divide-y divide-line', className)}>{children}</div>;
  return (
    <div className={cx('inset-divide', className)} style={{ ['--inset' as string]: `${inset}px` }}>
      {children}
    </div>
  );
}

/** Consistent tab header: small eyebrow line, large title, optional trailing action. */
/** `art`: optional decoration laid behind the header (absolutely positioned; see HeaderArt). */
export function PageHeader({ eyebrow, title, action, art }: { eyebrow?: ReactNode; title: ReactNode; action?: ReactNode; art?: ReactNode }) {
  return (
    <header className="relative flex items-end justify-between gap-3 px-1 pt-3">
      {art}
      <div className="relative min-w-0">
        {eyebrow && <div className="num text-caption text-fg-3">{eyebrow}</div>}
        <h1 className="num truncate text-[26px] leading-8 font-bold tracking-[-0.02em] text-fg">{title}</h1>
      </div>
      {action && <div className="relative mb-0.5 shrink-0">{action}</div>}
    </header>
  );
}

/** Small rounded icon tile used at the start of list rows. */
export function IconTile({ children, tone = 'neutral', size = 32 }: { children: ReactNode; tone?: 'neutral' | 'danger' | 'warning' | 'positive' | 'info'; size?: number }) {
  const t = {
    neutral: 'bg-subtle text-fg-2',
    danger: 'bg-danger-bg text-danger',
    warning: 'bg-warn-bg text-warn',
    positive: 'bg-pos-bg text-pos',
    info: 'bg-info-bg text-info',
  }[tone];
  return (
    <span className={cx('inline-flex shrink-0 items-center justify-center rounded-[9px]', t)} style={{ width: size, height: size }} aria-hidden>
      {children}
    </span>
  );
}

/**
 * Settings-style row: icon, label, trailing value. When `select` is given, a native
 * <select> covers the row so tapping anywhere opens the system picker.
 */
export function ListRow({
  icon,
  label,
  detail,
  value,
  onClick,
  chevron,
  danger,
  select,
}: {
  icon?: ReactNode;
  label: ReactNode;
  detail?: ReactNode;
  value?: ReactNode;
  onClick?: () => void;
  chevron?: boolean;
  danger?: boolean;
  select?: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }>; ariaLabel: string };
}) {
  const body = (
    <>
      {icon}
      <div className="min-w-0 flex-1">
        <p className={cx('truncate text-body', danger ? 'text-danger' : 'text-fg')}>{label}</p>
        {detail && <p className="truncate text-caption text-fg-3">{detail}</p>}
      </div>
      {value !== undefined && <span className="num max-w-[55%] shrink-0 truncate text-right text-body text-fg-2">{value}</span>}
      {(chevron || select) && <ChevronRight size={16} className="shrink-0 text-fg-3" aria-hidden />}
    </>
  );
  const cls = 'relative flex min-h-[52px] w-full items-center gap-3 px-card py-2.5 text-left';
  if (select) {
    return (
      <label className={cx(cls, 'cursor-pointer transition-colors hover:bg-subtle/50')}>
        {body}
        <select
          aria-label={select.ariaLabel}
          value={select.value}
          onChange={(e) => select.onChange(e.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        >
          {select.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return onClick ? (
    <button type="button" onClick={onClick} className={cx(cls, 'transition-colors hover:bg-subtle/50')}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Monogram({ name, className }: { name: string; className?: string }) {
  const letter = (name.trim()[0] ?? '?').toUpperCase();
  return (
    <span aria-hidden className={cx('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line bg-subtle text-caption font-semibold text-fg-2', className)}>
      {letter}
    </span>
  );
}

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      {icon && <div className="text-fg-3">{icon}</div>}
      <p className="text-card text-fg">{title}</p>
      {body && <p className="max-w-[260px] text-caption text-fg-3">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/* ---------- Sheet (bottom drawer, rendered inside the device frame) ---------- */

export const SheetRootContext = createContext<HTMLElement | null>(null);

/**
 * Modal focus: focus the panel on open, keep Tab inside it, call `onEscape` on Escape,
 * and give focus back to whatever had it when the dialog closes.
 */
function useDialogFocus(open: boolean, panelRef: RefObject<HTMLElement | null>, onEscape: () => void) {
  // Callers pass inline closures; reading the latest one through a ref keeps a parent re-render
  // (the clock ticks every 30 s) from re-running the effect, which would pull focus back to the panel.
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return escapeRef.current();
      if (e.key !== 'Tab' || !panelRef.current) return;
      // Keep keyboard focus inside the dialog: the page behind it is not reachable while it is open.
      const panel = panelRef.current;
      const items = [...panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(
        (el) => !el.hidden && el.getClientRects().length > 0,
      );
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!first || !last) {
        e.preventDefault();
        panel.focus();
      } else if (!active || !panel.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [open, panelRef]);
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  tall,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  tall?: boolean;
}) {
  const root = useContext(SheetRootContext);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useDialogFocus(open, panelRef, onClose);

  if (!open || !root) return null;
  return createPortal(
    <div className="absolute inset-0 z-40 flex flex-col justify-end">
      <div className="animate-fade-in absolute inset-0 bg-overlay" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'animate-sheet-in relative flex w-full flex-col rounded-t-xl bg-elevated shadow-sheet focus:outline-none',
          tall ? 'h-[92%]' : 'max-h-[92%]',
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-page pt-2 pb-1">
          <span className="absolute top-2 left-1/2 h-1 w-9 -translate-x-1/2 rounded-full bg-line-strong" aria-hidden />
          <h2 id={titleId} className="mt-3 min-w-0 truncate text-card text-fg">
            {title}
          </h2>
          <IconButton label="关闭" onClick={onClose} className="mt-2 -mr-2">
            <X size={18} />
          </IconButton>
        </div>
        <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-page pt-2 pb-4">{children}</div>
        {footer && <div className="shrink-0 border-t border-line px-page pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>,
    root,
  );
}

/* ---------- Popup (centered card: reminders, announcements) ---------- */

/**
 * A centered dialog card. `onEscape` runs on Escape (and on the backdrop when
 * `backdropCloses`); there is deliberately no built-in close button, so each
 * popup decides whether it offers one.
 */
export function Popup({
  open,
  onEscape,
  backdropCloses = true,
  labelledBy,
  children,
  testId,
}: {
  open: boolean;
  onEscape: () => void;
  backdropCloses?: boolean;
  labelledBy: string;
  children: ReactNode;
  testId?: string;
}) {
  const root = useContext(SheetRootContext);
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open, panelRef, onEscape);
  if (!open || !root) return null;
  return createPortal(
    <div className="absolute inset-0 z-40 flex items-center justify-center px-page">
      <div className="animate-fade-in absolute inset-0 bg-overlay" onClick={backdropCloses ? onEscape : undefined} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-popup={testId}
        tabIndex={-1}
        className="animate-toast-in relative flex max-h-[88%] w-full max-w-[360px] flex-col overflow-y-auto rounded-[20px] bg-elevated p-5 shadow-sheet focus:outline-none"
      >
        {children}
      </div>
    </div>,
    root,
  );
}

/* ---------- Confirm ---------- */

export function ConfirmSheet({
  open,
  title,
  body,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <div className="flex gap-2">
          <Button block onClick={onClose}>
            取消
          </Button>
          <Button
            block
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="text-body text-fg-2">{body}</div>
    </Sheet>
  );
}

export function ProgressBar({ value, tone = 'neutral', label, valueText }: { value: number; tone?: 'neutral' | 'warning' | 'danger' | 'positive'; label?: string; valueText?: string }) {
  const color = { neutral: 'bg-accent', warning: 'bg-warn', danger: 'bg-danger', positive: 'bg-pos' }[tone];
  const v = Math.max(0, Math.min(1, value));
  // A used-up limit has no fill to colour, so the track itself turns red.
  const track = tone === 'danger' && v === 0 ? 'bg-danger/30' : 'bg-subtle';
  return (
    <div
      className={cx('h-1.5 w-full overflow-hidden rounded-full', track)}
      role="progressbar"
      aria-label={label}
      aria-valuetext={valueText}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v * 100)}
    >
      <div className={cx('h-full rounded-full', color)} style={{ width: `${v * 100}%` }} />
    </div>
  );
}
