'use client';

import { Button } from '@/components/ui';
import { QcBadge, ReviewBadge, type StaticQc, type StaticReview } from './shared';

export interface StaticVersion {
  id: string;
  at: string;
  exports: Record<string, string>;
  qc?: { verdict?: string } | null;
  review?: StaticReview | null;
  note?: string;
}

/**
 * Earlier renders of an ad, newest first: when, what happened next (a
 * redesign, a re-export…), its check and review, and "Put back".
 */
export function VersionList({ versions, onRestore }: { versions: StaticVersion[]; onRestore: (id: string) => void }) {
  if (!versions.length) return null;
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-subsection text-ink">
        <span>Earlier versions ({versions.length})</span>
        <span className="text-ink-3 transition-transform group-open:rotate-90" aria-hidden>
          ›
        </span>
      </summary>
      <ul className="mt-3 divide-y divide-line overflow-hidden rounded-control border border-line">
        {versions.map((v) => {
          const thumb = v.exports['4:5'] ?? v.exports['1:1'] ?? Object.values(v.exports)[0];
          return (
            <li key={v.id} className="flex items-center gap-3 px-3 py-2.5">
              {thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumb} alt="" className="h-14 w-11 shrink-0 rounded-[6px] object-cover" />
              ) : (
                <span className="h-14 w-11 shrink-0 rounded-[6px] bg-subtle" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13.5px] font-medium tabular-nums text-ink">{new Date(v.at).toLocaleString()}</p>
                <p className="truncate text-caption font-normal text-ink-3" title={v.note}>
                  {Object.keys(v.exports).length} sizes{v.note ? ` · ${v.note}` : ''}
                </p>
                {(v.qc?.verdict || v.review) && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {v.qc?.verdict && <QcBadge qc={{ verdict: v.qc.verdict as StaticQc['verdict'], issues: [], checkedAt: v.at }} />}
                    {v.review && <ReviewBadge review={v.review} />}
                  </div>
                )}
              </div>
              <Button size="sm" onClick={() => onRestore(v.id)} className="shrink-0">
                Put back
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-caption font-normal text-ink-3">Every render keeps the files before it. An approval stays with the version it was given to.</p>
    </details>
  );
}
