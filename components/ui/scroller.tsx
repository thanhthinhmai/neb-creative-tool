'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

// Own copy: core.tsx renders this component, so importing from it would be circular.
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/**
 * A row that scrolls sideways (PageTabs) with Previous / Next buttons at its
 * ends, shown only while there is more to that side. The selected item
 * (aria-selected) is brought into view when it changes.
 */
export function TabScroller({ className, children, selectedKey }: { className?: string; children: ReactNode; selectedKey?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ prev: false, next: false });

  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const prev = el.scrollLeft > 1;
    const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((e) => (e.prev === prev && e.next === next ? e : { prev, next }));
  }, []);

  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [measure]);

  // Keep the selected tab visible (e.g. opening /settings?tab=backup on a narrow screen).
  useEffect(() => {
    row.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedKey]);

  const page = (dir: 1 | -1) => {
    const el = row.current;
    if (el) el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.7), behavior: 'smooth' });
  };

  const arrow = (dir: 1 | -1) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={dir === 1 ? 'Next tabs' : 'Previous tabs'}
      title={dir === 1 ? 'Next' : 'Previous'}
      onClick={() => page(dir)}
      className={cx(
        'absolute top-0 z-10 flex h-[calc(100%-1px)] w-10 items-start pt-0.5 text-ink-3 hover:text-ink',
        dir === 1 ? 'right-0 justify-end bg-gradient-to-l' : 'left-0 justify-start bg-gradient-to-r',
        'from-canvas from-55% to-transparent',
      )}
    >
      <span className="flex size-6 items-center justify-center rounded-full border border-line bg-surface shadow-sm">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={dir === 1 ? 'm9 18 6-6-6-6' : 'm15 18-6-6 6-6'} />
        </svg>
      </span>
    </button>
  );

  return (
    <div className={cx('relative', className)}>
      {edges.prev && arrow(-1)}
      <div ref={row} role="tablist" className="no-scrollbar flex gap-6 overflow-x-auto border-b border-line">
        {children}
      </div>
      {edges.next && arrow(1)}
    </div>
  );
}
