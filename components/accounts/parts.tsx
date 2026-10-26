'use client';

import type { ReactNode } from 'react';
import { Card, Menu, cx, type MenuItem } from '@/components/ui';

/**
 * Layout pieces shared by the Account cards: one card per kind of account
 * (header, a flush row per account, a footer to add another), a row with a
 * clear header (name + status + main action + ⋯), and a quiet "Details"
 * disclosure for the how-it-works text.
 */

export function ProviderCard({
  id,
  title,
  badges,
  description,
  actions,
  footer,
  details,
  children,
}: {
  id?: string;
  title: ReactNode;
  badges?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  details?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card id={id} padded={false} className="scroll-mt-6 transition-shadow">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
        <div className="min-w-0 flex-1 basis-[260px]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-section tracking-tight text-ink">{title}</h2>
            {badges}
          </div>
          {description && <p className="mt-1 max-w-[620px] text-secondary text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
      {(footer || details) && (
        <div className="space-y-3 border-t border-line px-5 py-3">
          {footer && <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{footer}</div>}
          {details}
        </div>
      )}
    </Card>
  );
}

/** The rows of a ProviderCard: flush, divided. */
export function AccountRows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-line border-t border-line">{children}</ul>;
}

/** One account: name + status badges + meta on the left, main action and ⋯ on the right, details below. */
export function AccountRow({
  name,
  nameTitle,
  extra,
  badges,
  meta,
  actions,
  menu,
  menuLabel,
  children,
}: {
  name: ReactNode;
  /** Full name on hover when it is cut. */
  nameTitle?: string;
  /** Next to the name (order arrows). */
  extra?: ReactNode;
  badges?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  menu?: (MenuItem | 'divider' | false | null | undefined)[];
  menuLabel?: string;
  children?: ReactNode;
}) {
  const items = (menu ?? []).filter(Boolean);
  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            <h3 className="min-w-0 max-w-full truncate text-subsection text-ink" title={nameTitle}>
              {name}
            </h3>
            {extra}
            {badges}
          </div>
          {meta && <div className="mt-1 min-w-0 break-words text-[13px] text-ink-3">{meta}</div>}
        </div>
        {(actions || items.length > 0) && (
          <div className="flex shrink-0 items-center gap-1.5">
            {actions}
            {items.length > 0 && <Menu label={menuLabel ?? 'More actions'} items={items} />}
          </div>
        )}
      </div>
      {children}
    </li>
  );
}

/** A quiet disclosure for how-it-works text, paths and other details. */
export function Details({ summary = 'How it works', children, className }: { summary?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <details className={cx('group text-[13px] text-ink-3', className)}>
      <summary className="inline-flex cursor-pointer select-none list-none items-center gap-1 rounded hover:text-ink [&::-webkit-details-marker]:hidden">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="transition-transform group-open:rotate-90">
          <path d="m9 18 6-6-6-6" />
        </svg>
        {summary}
      </summary>
      <div className="mt-2 max-w-[640px] space-y-1.5 break-words pl-5 leading-relaxed">{children}</div>
    </details>
  );
}

/** A small line of muted text with a spinner (waiting for a sign-in…). */
export function Waiting({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 flex items-center gap-2 text-[13px] text-accent-hover">
      <span className="inline-block size-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
