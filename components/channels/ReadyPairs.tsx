'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, toast } from '@/components/ui';
import type { ReadyPair } from '@/lib/sales/trends';
import type { TrendItem } from '@/lib/trends/store';
import { send } from './shared';

type Pair = { it: TrendItem; p: ReadyPair };
const MANY = 3;

/** Trends, on top: videos each with the best seller it suits. Clone starts it and stays here, so that several are approved in a row. */
export function ReadyPairs({ pairs, items, onOther, onHide }: { pairs: ReadyPair[]; items: TrendItem[]; onOther: (it: TrendItem) => void; onHide: (it: TrendItem) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  /** Started here: they stay, with a way to open them, when the list is read again. */
  const [started, setStarted] = useState<(Pair & { batchId: string })[]>([]);
  const waiting = pairs.flatMap((p) => items.filter((it) => it.id === p.id && !started.some((s) => s.it.id === it.id)).map((it): Pair & { batchId?: string } => ({ it, p })));
  const shown: (Pair & { batchId?: string })[] = [...started, ...waiting].slice(0, Math.max(MANY, started.length));
  if (!shown.length) return null;

  async function clone({ it, p }: Pair) {
    setBusy(it.id);
    const { ok, status, j } = await send('/api/sales/items', 'POST', { action: 'clone', itemIds: p.itemIds, videoLink: it.url });
    setBusy(null);
    if (ok) return setStarted((s) => [...s, { it, p, batchId: String(j.batchId) }]);
    toast.error(String(j.error ?? 'Could not start it.'));
    // Its page is not known: the dialog asks for it.
    if (status === 422) onOther(it);
  }

  return (
    <section aria-label="Ready to clone">
      <h2 className="mb-2 text-[15px] font-medium text-ink">Ready to clone</h2>
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map(({ it, p, batchId }) => (
          <li key={it.id} className="flex min-w-0 gap-3 rounded-card border border-line bg-surface p-3">
            <a href={it.url} target="_blank" rel="noreferrer" title={it.title} aria-label="Open the video" className="block h-28 w-16 shrink-0 overflow-hidden rounded-control bg-subtle">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {it.thumbnailUrl && <img src={it.thumbnailUrl} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />}
            </a>
            <div className="flex min-w-0 flex-1 flex-col">
              <p className="truncate text-caption text-ink-3">
                <Badge tone="accent">{Math.round((it.score ?? 0) * 10) / 10}×</Badge> {[it.look?.format, it.handle].filter(Boolean).join(' · ')}
              </p>
              <p className="mt-1.5 line-clamp-2 text-[14px] text-ink" title={p.title}>
                {p.title}
              </p>
              <p className="text-caption text-ink-3">
                {p.orders} order{p.orders === 1 ? '' : 's'} in 7 days
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-1 pt-2">
                {batchId ? (
                  <Link href={`/create/batch/${batchId}`} className="text-[13.5px] text-accent hover:underline">
                    Started · open
                  </Link>
                ) : (
                  <>
                    <Button size="sm" variant="accent" disabled={busy !== null} onClick={() => void clone({ it, p })} aria-label={`Clone for ${p.title}`}>
                      {busy === it.id ? 'Starting…' : 'Clone'}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => onOther(it)}>
                      Other product
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => onHide(it)}>
                      Hide
                    </Button>
                  </>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
