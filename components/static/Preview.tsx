'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '@/components/ui';

/**
 * A static ad full size, one size at a time: the exported PNGs (the files
 * that will run), or — in the clone editor — the live design not yet
 * rendered. Esc or a click outside closes it; ← → switch sizes.
 */

export interface PreviewItem {
  id: string;
  label: string;
  w: number;
  h: number;
  /** An image to show (an exported PNG)… */
  src?: string;
  /** …or an HTML document drawn at w×h (the live design). */
  html?: string;
  /** Offered as a download when set. */
  download?: string;
}

export function Preview(props: { title: string; items: PreviewItem[]; start?: string; onClose: () => void }) {
  const [at, setAt] = useState(() => Math.max(0, props.items.findIndex((i) => i.id === props.start)));
  const item = props.items[at] ?? props.items[0];
  const [view, setView] = useState({ w: 1200, h: 800 });

  useEffect(() => {
    const fit = () => setView({ w: window.innerWidth, h: window.innerHeight });
    fit();
    window.addEventListener('resize', fit);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
      if (e.key === 'ArrowRight') setAt((a) => (a + 1) % props.items.length);
      if (e.key === 'ArrowLeft') setAt((a) => (a - 1 + props.items.length) % props.items.length);
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('keydown', key);
    };
  }, [props]);

  if (!item) return null;
  // As large as the window allows, below the bar.
  const pad = view.w < 640 ? 24 : 80;
  const scale = Math.min((view.w - pad) / item.w, (view.h - 190) / item.h, 1);
  const w = Math.round(item.w * scale);
  const h = Math.round(item.h * scale);

  // On <body>, so no page container clips or offsets the overlay.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Preview: ${props.title}`} className="fixed inset-0 z-50 flex flex-col items-center bg-black/85 backdrop-blur-sm" onClick={props.onClose}>
      <div className="flex w-full max-w-page-wide flex-col gap-3 px-4 pt-4 text-white sm:px-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <p className="min-w-0 truncate text-[15px] font-medium" title={props.title}>
            {props.title}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {item.download && (
              <a
                href={item.download}
                download
                className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-control bg-white px-3 text-[13px] font-medium text-ink hover:bg-white/90"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" />
                </svg>
                Download PNG
              </a>
            )}
            <button
              type="button"
              onClick={props.onClose}
              aria-label="Close preview"
              title="Close (Esc)"
              className="grid size-8 place-items-center rounded-control text-white/80 hover:bg-white/15 hover:text-white"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden>
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
        {props.items.length > 1 && (
          <div role="tablist" aria-label="Sizes" className="no-scrollbar -mx-1 flex max-w-full gap-1 overflow-x-auto px-1">
            {props.items.map((i, k) => (
              <button
                key={i.id}
                type="button"
                role="tab"
                aria-selected={k === at}
                onClick={() => setAt(k)}
                className={cx(
                  'h-8 shrink-0 whitespace-nowrap rounded-control px-3 text-[13px] transition-colors',
                  k === at ? 'bg-white font-medium text-ink' : 'bg-white/10 text-white/85 hover:bg-white/20',
                )}
              >
                {i.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3" onClick={(e) => e.stopPropagation()}>
        {item.src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.src} alt="" style={{ width: w, height: h }} className="rounded-control shadow-modal" />
        ) : item.html ? (
          <div style={{ width: w, height: h }} className="overflow-hidden rounded-control shadow-modal">
            <iframe title={item.id} srcDoc={item.html} style={{ width: item.w, height: item.h, transform: `scale(${scale})`, transformOrigin: '0 0', border: 0 }} />
          </div>
        ) : null}
      </div>
      <p className="mb-3 px-4 text-center text-caption font-normal tabular-nums text-white/60">
        {item.w}×{item.h}
        {item.html ? ' · live design (not rendered yet)' : ''}
        <span className="hidden sm:inline"> · ← → to switch · Esc to close</span>
      </p>
    </div>,
    document.body,
  );
}
