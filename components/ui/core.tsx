import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { TabScroller } from './scroller';

/**
 * The app's shared look (tokens in app/globals.css; usage in ./README.md).
 * Server-safe: no hooks here, so these render in server and client components
 * alike. Interactive overlays (Modal, Menu, confirmDialog, toast) are in
 * ./overlay.tsx.
 */

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ── Buttons ───────────────────────────────────────────────────────────────

export const BUTTON = {
  base: 'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-control font-medium transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45',
  /** The one main action of a view. */
  primary: 'bg-ink text-white hover:bg-black',
  /** AI / generative actions only (Generate, Propose a fix, Clone an ad) — at most one per view. */
  accent: 'bg-accent text-white hover:bg-accent-hover',
  secondary: 'border border-line-strong bg-surface text-ink hover:bg-subtle',
  ghost: 'text-ink-2 hover:bg-subtle hover:text-ink',
  /** Delete / Remove. Put it in a ⋯ Menu, not as a resting red link on every card. */
  danger: 'border border-danger-line bg-surface text-danger hover:bg-danger-soft',
  /** Inline text link. */
  link: 'h-auto px-0 text-accent underline-offset-2 hover:underline',
  sm: 'h-8 px-3 text-[13px]',
  md: 'h-10 px-4 text-[14px]',
  lg: 'h-11 px-5 text-[15px]',
} as const;

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra?: string) {
  return cx(BUTTON.base, variant === 'link' ? BUTTON.link : cx(BUTTON[variant], BUTTON[size]), extra);
}

type ButtonProps = { variant?: ButtonVariant; size?: ButtonSize; href?: string; external?: boolean } & ComponentProps<'button'>;

/** A button; with `href` it is a link styled the same (`external` opens a new tab). */
export function Button({ variant = 'secondary', size = 'md', href, external, className, children, ...rest }: ButtonProps) {
  if (href) {
    const cls = buttonClass(variant, size, className);
    return external ? (
      <a href={href} target="_blank" rel="noreferrer" className={cls} title={rest.title} aria-label={rest['aria-label']}>
        {children}
      </a>
    ) : (
      <Link href={href} className={cls} title={rest.title} aria-label={rest['aria-label']}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" className={buttonClass(variant, size, className)} {...rest}>
      {children}
    </button>
  );
}

/** An icon-only button: always give it `label` (read aloud and shown as a tooltip). */
export function IconButton({
  label,
  variant = 'ghost',
  size = 'md',
  href,
  className,
  children,
  ...rest
}: { label: string; variant?: 'ghost' | 'secondary' | 'danger'; size?: 'sm' | 'md'; href?: string } & ComponentProps<'button'>) {
  const cls = cx(BUTTON.base, BUTTON[variant], size === 'sm' ? 'size-8' : 'size-10', 'px-0', className);
  if (href)
    return (
      <Link href={href} className={cls} aria-label={label} title={label}>
        {children}
      </Link>
    );
  return (
    <button type="button" aria-label={label} title={label} className={cls} {...rest}>
      {children}
    </button>
  );
}

// ── Page structure ────────────────────────────────────────────────────────

const SHELL = {
  wide: 'max-w-page-wide',
  default: 'max-w-page',
  narrow: 'max-w-page-narrow',
} as const;

/**
 * The page container: one gutter and three widths, so every page starts at
 * the same x. wide = libraries and Create · default = detail pages · narrow =
 * Settings, Account, forms. `full` = app-like screens (Editor, Copywriter): no
 * width, no padding.
 */
export function PageShell({ width = 'default', className, ...rest }: { width?: keyof typeof SHELL | 'full' } & ComponentProps<'div'>) {
  if (width === 'full') return <div className={cx('min-w-0', className)} {...rest} />;
  return <div className={cx('mx-auto w-full min-w-0 px-4 py-6 sm:px-6 lg:px-8 lg:py-8', SHELL[width], className)} {...rest} />;
}

/**
 * The top of a page: eyebrow (the sidebar group or a short kind — never the
 * title again), title, ≤2-line description, actions right at the title
 * baseline (they wrap below on a phone). `back` adds a Back button left of the
 * title on detail pages.
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  back,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label?: string };
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        {back && (
          <IconButton label={back.label ?? 'Back'} href={back.href} variant="ghost" className="-ml-2 mt-0.5">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m15 18-6-6 6-6" />
            </svg>
          </IconButton>
        )}
        <div className="min-w-0">
          {eyebrow && <p className="mb-1.5 text-caption font-semibold uppercase tracking-[0.08em] text-accent">{eyebrow}</p>}
          <h1 className="text-title tracking-tight text-ink">{title}</h1>
          {description && <p className="mt-2 max-w-[680px] text-body text-ink-3">{description}</p>}
        </div>
      </div>
      {/* Top-aligned: a disabled button with its reason under it stands level with the others. */}
      {actions && <div className="flex w-full flex-wrap items-start gap-2 sm:w-auto">{actions}</div>}
    </header>
  );
}

/** A section title inside a page (between cards), with optional actions. */
export function SectionHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-section tracking-tight text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-secondary text-ink-3">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

// ── Cards ─────────────────────────────────────────────────────────────────

/** A white section. Never put a Card inside a Card: lists inside a card are a flush <List>. */
export function Card({ className, padded = true, ...rest }: { padded?: boolean } & ComponentProps<'section'>) {
  return <section className={cx('rounded-card border border-line bg-surface', padded && 'p-5 lg:p-6', className)} {...rest} />;
}

export function CardHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-section tracking-tight text-ink">{title}</h2>
        {description && <p className="mt-1 max-w-[680px] text-secondary text-ink-3">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/**
 * A tile with media on top (thumbnail, video frame) and a body below. `aspect`
 * fixes the media box (4/5 for video thumbs, so 9:16 frames do not make the
 * grid endless); `media` is the image/video element, `overlay` sits on the
 * media's top-left (checkbox, badges).
 */
export function MediaCard({
  media,
  overlay,
  aspect = '4/5',
  selected,
  className,
  children,
  ...rest
}: { media: ReactNode; overlay?: ReactNode; aspect?: string; selected?: boolean } & ComponentProps<'article'>) {
  return (
    <article
      className={cx(
        'group relative flex flex-col overflow-hidden rounded-card border bg-surface transition-shadow hover:shadow-pop',
        selected ? 'border-ink ring-1 ring-ink' : 'border-line',
        className,
      )}
      {...rest}
    >
      <div className="relative overflow-hidden bg-subtle" style={{ aspectRatio: aspect }}>
        {media}
        {overlay && <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-2">{overlay}</div>}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-3.5">{children}</div>
    </article>
  );
}

// ── Tabs ──────────────────────────────────────────────────────────────────

/**
 * Segmented control: filters and toggles (All / Social / UGC, Newest / Best
 * CTR, 9:16 / 1:1). For tabs that change the page, use <PageTabs>.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
  className,
}: {
  options: readonly { id: T; label: ReactNode; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div role="tablist" className={cx('inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-subtle p-1', className)}>
      {options.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            'rounded-lg px-3.5 transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus',
            size === 'sm' ? 'h-7 text-[13px]' : 'h-8 text-[14px]',
            value === t.id ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
          )}
        >
          {t.label}
          {t.count !== undefined && <span className="ml-1.5 tabular-nums text-ink-3">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** @deprecated name kept for older imports — use <Segmented options=…>. */
export function Tabs<T extends string>(props: {
  tabs: readonly { id: T; label: ReactNode; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return <Segmented options={props.tabs} value={props.value} onChange={props.onChange} className={props.className} />;
}

/**
 * Underline tabs for sections of a page (Settings tabs, Account Plans / API
 * keys). Each tab is a link (`href`, keeps the address shareable) or a button
 * (`onChange`). When they do not fit, the row scrolls sideways with Previous /
 * Next buttons at its ends (./scroller.tsx).
 */
export function PageTabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: readonly { id: T; label: ReactNode; count?: number; href?: string }[];
  value: T;
  onChange?: (id: T) => void;
  className?: string;
}) {
  const item = (on: boolean) =>
    cx(
      '-mb-px shrink-0 whitespace-nowrap border-b-2 pb-2.5 text-body transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus',
      on ? 'border-ink font-medium text-ink' : 'border-transparent text-ink-3 hover:text-ink',
    );
  return (
    <TabScroller className={className} selectedKey={value}>
      {tabs.map((t) => {
        const count = t.count !== undefined && <span className="ml-1.5 tabular-nums text-ink-3">{t.count}</span>;
        return t.href ? (
          <Link key={t.id} href={t.href} role="tab" aria-selected={value === t.id} className={item(value === t.id)}>
            {t.label}
            {count}
          </Link>
        ) : (
          <button key={t.id} type="button" role="tab" aria-selected={value === t.id} onClick={() => onChange?.(t.id)} className={item(value === t.id)}>
            {t.label}
            {count}
          </button>
        );
      })}
    </TabScroller>
  );
}

// ── Badges ────────────────────────────────────────────────────────────────

const BADGE = {
  neutral: 'border-line-strong bg-subtle text-ink-2',
  accent: 'border-accent-line bg-accent-soft text-accent-hover',
  success: 'border-success-line bg-success-soft text-success',
  warn: 'border-warn-line bg-warn-soft text-warn',
  danger: 'border-danger-line bg-danger-soft text-danger',
} as const;

export type Tone = keyof typeof BADGE;

/**
 * A pill. Status mapping used everywhere: Ready / done / signed in = success ·
 * Review / QC issues / near limit = warn · Failed / refused / proxy down =
 * danger · Queued / running = accent with `pulse` · Draft / not used = neutral.
 */
export function Badge({ tone = 'neutral', pulse, className, children, ...rest }: { tone?: Tone; pulse?: boolean } & ComponentProps<'span'>) {
  return (
    <span className={cx('inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[12px] font-medium', BADGE[tone], className)} {...rest}>
      {pulse && <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden />}
      {children}
    </span>
  );
}

/** SOCIAL / UGC / VSL — a quiet neutral tag that does not out-shout the title. */
export function KindTag({ className, ...rest }: ComponentProps<'span'>) {
  return <Badge tone="neutral" className={cx('text-[11.5px] uppercase tracking-wide', className)} {...rest} />;
}

// ── Form controls ─────────────────────────────────────────────────────────

/** Inputs, selects and textareas share this. `h-10` lines them up with md buttons. */
export const CONTROL =
  'rounded-control border border-line-strong bg-surface px-3.5 text-[14.5px] text-ink placeholder:text-ink-4 outline-none transition-shadow focus:border-violet-400 focus:ring-4 focus:ring-focus disabled:bg-subtle disabled:text-ink-3';
export const CONTROL_SIZE = { sm: 'h-8 text-[13px] px-3', md: 'h-10' } as const;

/** Full width unless the screen gives its own width (w-auto, w-40, max-w-… ). */
const width = (className?: string) => (className && /(^|\s)(w-|min-w-|max-w-|flex-1|basis-)/.test(className) ? '' : 'w-full');

const CHEVRON =
  "appearance-none bg-no-repeat bg-[right_12px_center] pr-9 bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%236b6b74' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")]";

export function Input({ className, controlSize = 'md', ...rest }: { controlSize?: keyof typeof CONTROL_SIZE } & ComponentProps<'input'>) {
  return <input className={cx(CONTROL, width(className), CONTROL_SIZE[controlSize], className)} {...rest} />;
}
export function Select({ className, controlSize = 'md', ...rest }: { controlSize?: keyof typeof CONTROL_SIZE } & ComponentProps<'select'>) {
  return <select className={cx(CONTROL, width(className), CONTROL_SIZE[controlSize], CHEVRON, className)} {...rest} />;
}
export function Textarea({ className, ...rest }: ComponentProps<'textarea'>) {
  return <textarea className={cx(CONTROL, width(className), 'min-h-24 py-2.5 leading-relaxed', className)} {...rest} />;
}

/** Label + control + hint (or error). */
export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="mb-1.5 block text-[13.5px] font-medium text-ink-2">{label}</span>
      {children}
      {error ? <span className="mt-1.5 block text-[13px] text-danger">{error}</span> : hint ? <span className="mt-1.5 block text-[13px] text-ink-3">{hint}</span> : null}
    </label>
  );
}

export function Checkbox({ label, className, ...rest }: { label?: ReactNode } & Omit<ComponentProps<'input'>, 'type'>) {
  const box = <input type="checkbox" className="size-4 shrink-0 rounded-[5px] accent-[var(--color-accent)]" {...rest} />;
  if (!label) return box;
  return (
    <label className={cx('inline-flex items-center gap-2 text-body text-ink-2', className)}>
      {box}
      {label}
    </label>
  );
}

/** An on/off setting (account Turn off/on, Warm up new accounts…). */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
  className,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={cx('inline-flex items-center gap-2.5 text-body text-ink-2', disabled && 'opacity-45', className)}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus',
          checked ? 'bg-accent' : 'bg-line-strong',
        )}
      >
        <span className={cx('absolute left-0 top-0.5 size-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
      </button>
      {label}
    </label>
  );
}

/** A labelled range: name and current value are always shown. */
export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  format = (v) => String(v),
  disabled,
  className,
}: {
  label: ReactNode;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={cx('block', disabled && 'opacity-45', className)}>
      <span className="mb-1.5 flex items-baseline justify-between text-[13px] text-ink-2">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-ink-3">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 w-full cursor-pointer appearance-none rounded-full bg-line-strong accent-[var(--color-ink)] [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-ink [&::-moz-range-thumb]:bg-surface [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-ink [&::-webkit-slider-thumb]:bg-surface [&::-webkit-slider-thumb]:shadow"
      />
    </label>
  );
}

// ── Lists and tables ──────────────────────────────────────────────────────

/** A flush divided list (inside a Card or on its own with `bordered`). */
export function List({ bordered, className, ...rest }: { bordered?: boolean } & ComponentProps<'ul'>) {
  return <ul className={cx('divide-y divide-line', bordered && 'overflow-hidden rounded-card border border-line bg-surface', className)} {...rest} />;
}

/** One row: leading (icon/avatar), title + meta, trailing actions (more than two → a ⋯ Menu). */
export function ListRow({
  leading,
  title,
  meta,
  actions,
  className,
  children,
  ...rest
}: { leading?: ReactNode; title?: ReactNode; meta?: ReactNode; actions?: ReactNode } & Omit<ComponentProps<'li'>, 'title'>) {
  return (
    <li className={cx('flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-subtle', className)} {...rest}>
      {leading && <div className="shrink-0">{leading}</div>}
      <div className="min-w-0 flex-1">
        {title && <div className="truncate text-body text-ink">{title}</div>}
        {meta && <div className="mt-0.5 text-[13px] text-ink-3">{meta}</div>}
        {children}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </li>
  );
}

export function Table({ className, ...rest }: ComponentProps<'table'>) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cx('w-full border-collapse text-[14px]', className)} {...rest} />
    </div>
  );
}
export function Th({ className, numeric, ...rest }: { numeric?: boolean } & ComponentProps<'th'>) {
  return <th className={cx('h-10 border-b border-line px-3 text-left text-caption font-medium text-ink-3', numeric && 'text-right', className)} {...rest} />;
}
export function Td({ className, numeric, ...rest }: { numeric?: boolean } & ComponentProps<'td'>) {
  return <td className={cx('h-12 border-b border-line px-3 text-ink-2', numeric && 'text-right tabular-nums', className)} {...rest} />;
}

// ── Feedback ──────────────────────────────────────────────────────────────

/** An empty state: optional icon, a title, one line, a primary action. */
export function Empty({ icon, title, children, action, className }: { icon?: ReactNode; title?: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-col items-center gap-2 rounded-card border border-dashed border-line-strong px-6 py-10 text-center', className)}>
      {icon && <div className="mb-1 grid size-12 place-items-center rounded-full bg-subtle text-ink-3">{icon}</div>}
      {title && <p className="text-subsection text-ink">{title}</p>}
      {children && <p className="max-w-[420px] text-secondary text-ink-3">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

const NOTICE = {
  info: 'border-accent-line bg-accent-soft text-violet-900',
  success: 'border-success-line bg-success-soft text-success',
  warn: 'border-warn-line bg-warn-soft text-warn',
  danger: 'border-danger-line bg-danger-soft text-danger',
} as const;

/** An inline notice: tone, optional bold title, optional action on the right. */
export function Notice({
  tone = 'info',
  title,
  action,
  className,
  children,
  ...rest
}: { tone?: keyof typeof NOTICE; title?: ReactNode; action?: ReactNode } & Omit<ComponentProps<'div'>, 'title'>) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cx('flex items-start gap-3 rounded-control border px-3.5 py-2.5 text-[13.5px] leading-relaxed', NOTICE[tone], className)} {...rest}>
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={cx('inline-block shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent', className)}
      style={{ width: size, height: size }}
    />
  );
}

/** A grey placeholder shaped like what is loading (`className` gives it size). */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('animate-pulse rounded-control bg-subtle', className)} />;
}

// ── Brand ─────────────────────────────────────────────────────────────────

/** The logo mark. The rose→violet gradient lives here and in Avatar only — never on buttons. */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cx('grid shrink-0 place-items-center rounded-lg bg-gradient-to-br from-rose-500 to-violet-600 font-bold text-white shadow-sm', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.47) }}
    >
      C
    </span>
  );
}

export function Avatar({ name, size = 36, className }: { name: string; size?: number; className?: string }) {
  return (
    <span
      className={cx('grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-orange-400 to-rose-500 font-semibold uppercase text-white', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.39) }}
    >
      {name[0]}
    </span>
  );
}
