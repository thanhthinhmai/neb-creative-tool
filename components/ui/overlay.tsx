'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { BUTTON, buttonClass, cx } from './core';

/**
 * The interactive overlays of the kit (usage in ./README.md):
 *   <Modal>          dialog: Esc / overlay click close it, focus stays inside, bottom sheet on a phone
 *   confirmDialog()  promise-based replacement for window.confirm
 *   toast()          short feedback ("Saved", "Copied"), bottom-right, auto-dismiss
 *   <Menu>           ⋯ menus: keyboard (↑ ↓ Enter Esc) and outside click
 *   <UiHost/>        mounted once in the layout: renders confirm dialogs and toasts
 */

// ── Modal ─────────────────────────────────────────────────────────────────

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  onClose,
  title,
  description,
  footer,
  width = 520,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  width?: number;
  children?: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    // Focus the first control (or the panel) when the dialog opens.
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'Tab' && panel.current) {
        // Keep Tab inside the dialog.
        const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!items.length) return;
        const [a, z] = [items[0], items[items.length - 1]];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          z.focus();
        } else if (!e.shiftKey && document.activeElement === z) {
          e.preventDefault();
          a.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px] max-sm:items-end max-sm:p-0" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className="max-h-[90vh] w-full animate-pop-in overflow-y-auto rounded-modal bg-surface p-6 shadow-modal outline-none max-sm:max-h-[85vh] max-sm:rounded-b-none"
        style={{ maxWidth: width }}
      >
        {(title || description) && (
          <div className="mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              {title && (
                <h2 id={titleId} className="text-section tracking-tight text-ink">
                  {title}
                </h2>
              )}
              {description && <p className="mt-1 text-secondary text-ink-3">{description}</p>}
            </div>
            <button type="button" onClick={onClose} aria-label="Close" title="Close" className={cx(BUTTON.base, BUTTON.ghost, 'size-8 shrink-0 px-0 text-[18px]')}>
              ×
            </button>
          </div>
        )}
        {children}
        {footer && <div className="flex flex-wrap justify-end gap-2 pt-5">{footer}</div>}
      </div>
    </div>
  );
}

// ── A tiny store for the host (confirm dialogs and toasts) ───────────────

interface ConfirmRequest {
  id: number;
  title: ReactNode;
  message?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

export type ToastTone = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  message: ReactNode;
  tone: ToastTone;
  action?: { label: string; onClick: () => void };
  duration: number;
}

let state: { confirm: ConfirmRequest | null; toasts: ToastItem[]; hosted: boolean } = { confirm: null, toasts: [], hosted: false };
const listeners = new Set<() => void>();
let seq = 0;
const emit = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

/**
 * Ask before doing something: resolves true when confirmed. Replaces
 * window.confirm — name the object and what happens ("Delete 'Hockey
 * jersey'? Its 13 clips are removed."). `danger` makes the button red.
 * Falls back to window.confirm when <UiHost/> is not mounted (e.g. a
 * signed-out page).
 */
export function confirmDialog(opts: { title: ReactNode; message?: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean }): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (!state.hosted) {
    const text = [opts.title, opts.message].filter((x) => typeof x === 'string').join('\n\n');
    return Promise.resolve(window.confirm(text || 'Are you sure?'));
  }
  state.confirm?.resolve(false);
  return new Promise((resolve) => {
    emit({
      confirm: {
        id: ++seq,
        title: opts.title,
        message: opts.message,
        confirmLabel: opts.confirmLabel ?? (opts.danger ? 'Delete' : 'Confirm'),
        cancelLabel: opts.cancelLabel ?? 'Cancel',
        danger: Boolean(opts.danger),
        resolve,
      },
    });
  });
}

/** Tell the user it happened: toast('Saved'), toast('Could not save', { tone: 'error' }), with an optional action. */
export function toast(message: ReactNode, opts: { tone?: ToastTone; action?: { label: string; onClick: () => void }; duration?: number } = {}): void {
  if (typeof window === 'undefined') return;
  const item: ToastItem = { id: ++seq, message, tone: opts.tone ?? 'success', action: opts.action, duration: opts.duration ?? (opts.tone === 'error' ? 7000 : 4000) };
  emit({ toasts: [...state.toasts, item].slice(-4) });
}
toast.success = (m: ReactNode) => toast(m, { tone: 'success' });
toast.error = (m: ReactNode) => toast(m, { tone: 'error' });
toast.info = (m: ReactNode) => toast(m, { tone: 'info' });

function useHostState() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => state,
  );
}

/** Mount once (app/layout.tsx): renders confirm dialogs and the toast stack. */
export function UiHost() {
  const s = useHostState();
  useEffect(() => {
    state = { ...state, hosted: true };
    return () => {
      state = { ...state, hosted: false };
    };
  }, []);

  const close = useCallback((ok: boolean) => {
    state.confirm?.resolve(ok);
    emit({ confirm: null });
  }, []);

  const c = s.confirm;
  return (
    <>
      <Modal
        open={Boolean(c)}
        onClose={() => close(false)}
        title={c?.title}
        width={460}
        footer={
          c && (
            <>
              <button type="button" className={buttonClass('secondary')} onClick={() => close(false)}>
                {c.cancelLabel}
              </button>
              <button type="button" data-autofocus className={buttonClass(c.danger ? 'danger' : 'primary')} onClick={() => close(true)}>
                {c.confirmLabel}
              </button>
            </>
          )
        }
      >
        {c?.message && <div className="text-body text-ink-2">{c.message}</div>}
      </Modal>
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2">
        {s.toasts.map((t) => (
          <ToastView key={t.id} t={t} />
        ))}
      </div>
    </>
  );
}

function ToastView({ t }: { t: ToastItem }) {
  useEffect(() => {
    const timer = setTimeout(() => emit({ toasts: state.toasts.filter((x) => x.id !== t.id) }), t.duration);
    return () => clearTimeout(timer);
  }, [t]);
  const dot = t.tone === 'error' ? 'bg-rose-400' : t.tone === 'info' ? 'bg-violet-300' : 'bg-emerald-400';
  return (
    <div role={t.tone === 'error' ? 'alert' : 'status'} className="pointer-events-auto flex animate-toast-in items-start gap-3 rounded-xl bg-ink px-4 py-3 text-[14px] text-white shadow-pop">
      <span className={cx('mt-1.5 size-2 shrink-0 rounded-full', dot)} aria-hidden />
      <div className="min-w-0 flex-1 leading-snug">{t.message}</div>
      {t.action && (
        <button
          type="button"
          onClick={() => {
            t.action!.onClick();
            emit({ toasts: state.toasts.filter((x) => x.id !== t.id) });
          }}
          className="shrink-0 font-medium text-violet-200 hover:text-white"
        >
          {t.action.label}
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={() => emit({ toasts: state.toasts.filter((x) => x.id !== t.id) })} className="shrink-0 text-white/60 hover:text-white">
        ×
      </button>
    </div>
  );
}

// ── Menu ──────────────────────────────────────────────────────────────────

export interface MenuItem {
  label: ReactNode;
  icon?: ReactNode;
  onSelect?: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
}

/**
 * A ⋯ / dropdown menu. `trigger` renders the button (gets the toggle props);
 * items are actions or links; `danger` items are red. Opens below, aligned
 * `start` or `end`; `up` opens above (sidebar user card).
 */
export function Menu({
  label = 'More',
  trigger,
  items,
  align = 'end',
  up,
  className,
}: {
  label?: string;
  trigger?: (p: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': 'menu'; 'aria-label': string; title: string }) => ReactNode;
  items: (MenuItem | 'divider' | false | null | undefined)[];
  align?: 'start' | 'end';
  up?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(-1);
  // Opened above on its own when it would run past the bottom of the window: a menu hanging
  // below the page made the page longer, and the sidebar's background ended short of it.
  // Measured as it mounts (before it is painted) and moved by its style: no second render.
  const box = useRef<HTMLDivElement>(null);
  const place = (el: HTMLDivElement | null) => {
    if (!el || up) return;
    const at = box.current?.getBoundingClientRect();
    const h = el.offsetHeight;
    // A scrolling box around it (a table) cuts off what goes past its top.
    let top = 0;
    for (let p = box.current?.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') top = Math.max(top, p.getBoundingClientRect().top);
    if (at && at.bottom + h + 12 > window.innerHeight && at.top - h - 12 > top) Object.assign(el.style, { top: 'auto', bottom: '100%', marginTop: '0', marginBottom: '0.5rem' });
  };
  // A divider only between items: none first, last, or twice in a row.
  const list: (MenuItem | 'divider')[] = [];
  for (const it of items.filter(Boolean) as (MenuItem | 'divider')[]) {
    if (it === 'divider' && (!list.length || list[list.length - 1] === 'divider')) continue;
    list.push(it);
  }
  if (list[list.length - 1] === 'divider') list.pop();
  const actionable = list.map((it, i) => (it !== 'divider' && !it.disabled ? i : -1)).filter((i) => i >= 0);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', outside);
    return () => window.removeEventListener('mousedown', outside);
  }, [open]);

  useEffect(() => {
    if (open && focus >= 0) box.current?.querySelector<HTMLElement>(`[data-menu-index="${focus}"]`)?.focus();
  }, [open, focus]);

  const toggle = () => {
    setOpen((o) => !o);
    setFocus(-1);
  };
  const choose = (it: MenuItem) => {
    setOpen(false);
    it.onSelect?.();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        if (e.target instanceof HTMLButtonElement && e.key !== 'ArrowDown') return;
        e.preventDefault();
        setOpen(true);
        setFocus(actionable[0] ?? -1);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const at = actionable.indexOf(focus);
      const next = e.key === 'ArrowDown' ? actionable[(at + 1) % actionable.length] : actionable[(at - 1 + actionable.length) % actionable.length];
      setFocus(next ?? -1);
    } else if (e.key === 'Tab') setOpen(false);
  };

  const props = { onClick: toggle, 'aria-expanded': open, 'aria-haspopup': 'menu' as const, 'aria-label': label, title: label };
  const itemCls = (it: MenuItem) =>
    cx(
      // min-h, not h: a two-line item (label + hint, or a long label) grows instead of overlapping the next one.
      'flex min-h-9 w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-[14px] outline-none hover:bg-subtle focus:bg-subtle disabled:opacity-45',
      it.danger ? 'text-danger' : 'text-ink',
    );
  return (
    <div ref={box} className={cx('relative inline-block', className)} onKeyDown={onKey}>
      {trigger ? (
        trigger(props)
      ) : (
        <button type="button" {...props} className={cx(BUTTON.base, BUTTON.secondary, 'size-8 px-0 text-[16px] leading-none text-ink-2')}>
          ⋯
        </button>
      )}
      {open && (
        <div
          ref={place}
          role="menu"
          className={cx(
            'absolute z-40 min-w-48 animate-pop-in rounded-xl border border-line bg-surface p-1.5 shadow-pop',
            align === 'end' ? 'right-0' : 'left-0',
            up ? 'bottom-full mb-2' : 'top-full mt-1.5',
          )}
        >
          {list.map((it, i) =>
            it === 'divider' ? (
              <div key={`d${i}`} className="my-1 h-px bg-line" role="separator" />
            ) : it.href ? (
              <Link key={i} href={it.href} role="menuitem" data-menu-index={i} tabIndex={-1} onClick={() => setOpen(false)} className={itemCls(it)}>
                {it.icon}
                {it.label}
              </Link>
            ) : (
              <button key={i} type="button" role="menuitem" data-menu-index={i} tabIndex={-1} disabled={it.disabled} onClick={() => choose(it)} className={itemCls(it)}>
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
