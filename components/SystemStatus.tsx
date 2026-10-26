'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { SystemIssue } from '@/app/api/system/route';
import { buttonClass, cx } from '@/components/ui';

/** The button on an issue says where it goes. */
function actionLabel(href: string): string {
  if (href.startsWith('/settings?tab=')) return `Open ${href.split('tab=')[1].replace(/^\w/, (c) => c.toUpperCase())}`;
  if (href.startsWith('/accounts?tab=keys')) return 'Open API keys';
  if (href.startsWith('/accounts')) return 'Open Accounts';
  if (href.startsWith('/videos')) return 'Open Videos';
  return 'Open';
}

const DISMISS_KEY = 'system-banner-dismissed';
const DISMISS_MS = 60 * 60_000;
/** The clock, read only from effects and click handlers. */
const clock = () => Date.now();

function readDismissed(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

/**
 * A strip at the top of every page when work would sit still without saying
 * so: no worker running, an account needing its holder, a proxy down
 * (GET /api/system). Errors stay; warnings can be hidden for an hour.
 */
export function SystemStatus() {
  const [issues, setIssues] = useState<SystemIssue[]>([]);
  const [dismissed, setDismissed] = useState<Record<string, number>>({});
  // When the hidden-until times were last compared (kept in state: no clock read while rendering).
  const [now, setNow] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/system', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (alive && j) {
            setIssues(j.issues ?? []);
            setDismissed(readDismissed());
            setNow(clock());
          }
        })
        .catch(() => {});
    void load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  function dismiss(key: string) {
    const at = clock();
    const next = { ...readDismissed(), [key]: at + DISMISS_MS };
    try {
      localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
    } catch {
      /* private mode: hidden until reload */
    }
    setDismissed(next);
    setNow(at);
  }

  const shown = issues.filter((i) => i.level === 'error' || !(dismissed[i.key] > now));
  if (!shown.length) return null;
  return (
    <div className="sticky top-14 z-30 md:top-0">
      {shown.map((i) => {
        const error = i.level === 'error';
        return (
          <div
            key={i.key}
            role={error ? 'alert' : 'status'}
            className={cx(
              'flex min-h-10 items-center gap-3 border-b px-4 py-1.5 text-[14px] lg:px-8',
              error ? 'border-danger-line bg-danger-soft text-danger' : 'border-warn-line bg-warn-soft text-warn',
            )}
          >
            <span className={cx('size-2 shrink-0 rounded-full', error ? 'bg-rose-500' : 'bg-amber-500')} aria-hidden />
            <span className="min-w-0 flex-1 leading-snug">{i.text}</span>
            {i.href && (
              <Link href={i.href} className={buttonClass('secondary', 'sm', 'shrink-0 bg-white/70')}>
                {actionLabel(i.href)}
              </Link>
            )}
            {!error && (
              <button
                type="button"
                onClick={() => dismiss(i.key)}
                aria-label="Hide for an hour"
                title="Hide for an hour"
                className="grid size-8 shrink-0 place-items-center rounded-control text-[16px] opacity-70 hover:bg-black/5 hover:opacity-100"
              >
                ×
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
