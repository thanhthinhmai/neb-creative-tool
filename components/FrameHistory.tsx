import type { FrameVersion } from '@/lib/social/clipQcTypes';
import { Button } from '@/components/ui';

/**
 * A shot's earlier frames — what each redraw, zoom or crop replaced — with a
 * Restore button. Restoring is free (nothing is drawn) and can be undone the
 * same way, since the frames it replaces join the list.
 */
export function FrameHistory(props: { history: FrameVersion[] | null | undefined; busy?: boolean; onRestore?: (index: number) => void; className?: string }) {
  const history = props.history ?? [];
  if (!history.length) return null;
  const verdict = (v: FrameVersion) =>
    !v.frameQc ? 'not checked' : v.frameQc.verdict === 'pass' ? '✓ checked OK' : v.frameQc.verdict === 'warn' ? '⚠ worth a look' : '✕ problem found';
  return (
    <details className={`group text-secondary text-ink-2 ${props.className ?? ''}`}>
      <summary className="inline-flex cursor-pointer list-none select-none items-center gap-1 text-caption font-medium text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
        Earlier versions <span className="tabular-nums">({history.length})</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden className="transition-transform group-open:rotate-180">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <ul className="mt-2 space-y-2">
        {history.map((v, i) => (
          <li key={`${v.at}-${i}`} className="flex flex-wrap items-center gap-2.5">
            <span className="flex shrink-0 gap-1">
              {[v.frameUrl, v.endFrameUrl]
                .filter((u): u is string => Boolean(u))
                .map((u) => (
                  <a key={u} href={u} target="_blank" rel="noreferrer" title="Open full size">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={u} alt="" className="h-16 w-9 rounded-md object-cover" />
                  </a>
                ))}
            </span>
            <span className="min-w-0 flex-1 break-words text-caption text-ink-3">
              Replaced by {v.replacedBy} · {new Date(v.at).toLocaleTimeString()} · {verdict(v)}
            </span>
            {props.onRestore && (
              <Button size="sm" variant="secondary" disabled={props.busy} onClick={() => props.onRestore!(i)}>
                Restore
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
