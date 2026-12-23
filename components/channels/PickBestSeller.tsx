'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Field, Input, Modal, Notice, Spinner } from '@/components/ui';
import { fold } from '@/lib/products/match';
import { photoAt } from '@/lib/sales/photo';
import type { SalesRow } from '@/lib/sales/store';
import { productsFor, type VideoSeen } from '@/lib/sales/trends';
import { cloneFor } from './cloneFor';
import { send } from './shared';

export type VideoToClone = VideoSeen & { url: string; /** Open Create filled in, to change the settings, instead of starting now. */ options?: boolean };

/** Rows drawn at once: the search finds the rest. */
const SHOWN = 30;

/** Trends › Clone: which best seller the video is made for. Those that suit it come first; picking one starts the clone and opens its page. */
export function PickBestSeller({ video, onClose }: { video: VideoToClone; onClose: () => void }) {
  const router = useRouter();
  const [rows, setRows] = useState<SalesRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [opening, setOpening] = useState<string | null>(null);
  // Its shop does not tell where its page is (Etsy, a CSV): the person does.
  const [asking, setAsking] = useState<SalesRow | null>(null);
  const [link, setLink] = useState('');
  const [preview, setPreview] = useState<SalesRow | null>(null);
  // Escape leaves the photos first, then the dialog. Kept the same between draws: the dialog moves the focus when it changes.
  const close = useCallback(() => (preview ? setPreview(null) : onClose()), [preview, onClose]);

  useEffect(() => {
    let gone = false;
    void fetch('/api/sales', { cache: 'no-store' })
      .then(async (r) => ({ ok: r.ok, j: await r.json().catch(() => null) }))
      .catch(() => ({ ok: false, j: null }))
      .then(({ ok, j }) => {
        if (gone) return;
        if (ok && j) setRows(j.rows as SalesRow[]);
        else setError(String(j?.error ?? 'Could not load the best sellers.'));
      });
    return () => {
      gone = true;
    };
  }, []);

  const list = useMemo(() => (rows ? productsFor(rows, video) : null), [rows, video]);
  const want = fold(q).split(/\s+/).filter(Boolean);
  const hit = (r: SalesRow) => {
    const t = fold(r.title);
    return want.every((w) => t.includes(w));
  };
  const suits = list?.suits.filter(hit) ?? [];
  const others = list?.others.filter(hit) ?? [];

  async function pick(r: SalesRow, page?: string) {
    setOpening(r.key);
    setError(null);
    if (video.options) return router.push(await cloneFor(video.url, r.itemIds));
    const { ok, status, j } = await send('/api/sales/items', 'POST', { action: 'clone', itemIds: r.itemIds, videoLink: video.url, link: page });
    if (ok) return router.push(`/create/batch/${j.batchId}`);
    setOpening(null);
    if (status === 422 && !page) {
      setPreview(null);
      return setAsking(r);
    }
    setError(String(j.error ?? 'Could not start it.'));
  }
  const group = (label: string, some: SalesRow[]) =>
    some.length > 0 && (
      <section aria-label={label}>
        <h3 className="px-2 pb-1 pt-3 text-caption text-ink-3">{label}</h3>
        <ul>
          {some.map((r) => (
            <li key={r.key} className="flex items-center gap-1 rounded-md hover:bg-subtle">
              <Photo r={r} onOpen={() => setPreview(r)} />
              <button
                type="button"
                disabled={opening !== null}
                onClick={() => void pick(r)}
                title={r.title}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left text-[14px] text-ink disabled:opacity-60"
              >
                <span className="line-clamp-2 min-w-0 flex-1">{r.title}</span>
                <span className="shrink-0 text-[13px] tabular-nums text-ink-3">{opening === r.key ? (video.options ? 'Opening…' : 'Starting…') : `${r.orders} order${r.orders === 1 ? '' : 's'}`}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <Modal
      open
      onClose={close}
      width={600}
      title="Which product is it for?"
      footer={
        asking ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setAsking(null)} disabled={opening !== null}>
              Back
            </Button>
            <Button size="sm" variant="accent" onClick={() => void pick(asking, link.trim())} disabled={opening !== null || !/^https?:\/\/\S+\.\S+/.test(link.trim())}>
              {opening ? 'Starting…' : 'Clone'}
            </Button>
          </>
        ) : preview ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)} disabled={opening !== null} data-autofocus>
              Back
            </Button>
            <Button size="sm" variant="accent" onClick={() => void pick(preview)} disabled={opening !== null}>
              {opening ? (video.options ? 'Opening…' : 'Starting…') : 'Clone'}
            </Button>
          </>
        ) : (
          <>
            {!video.options && <span className="mr-auto text-caption text-ink-3">Pick one and the clone starts.</span>}
            <Button size="sm" variant="ghost" href={`/create?link=${encodeURIComponent(video.url)}`}>
              Another product
            </Button>
          </>
        )
      }
    >
      <p className="mb-3 truncate text-[13.5px] text-ink-3" title={video.title}>
        {video.title || video.url}
      </p>
      {error && <Notice tone="warn">{error}</Notice>}
      {!list && !error && <Spinner />}
      {asking && (
        <Field label={asking.title} hint="Its page in your shop was not found. Paste it: its photos and facts are read from there.">
          <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" autoFocus />
        </Field>
      )}
      {list && !asking && (
        <div className="relative">
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search best sellers…" aria-label="Search best sellers" autoFocus data-autofocus={preview ? undefined : true} />
          <div className="mt-1 h-[min(400px,50vh)] overflow-y-auto">
            {group('Suits this video', suits)}
            {group(suits.length ? 'Other best sellers, orders in 7 days' : 'Best sellers, orders in 7 days', others.slice(0, SHOWN))}
            {others.length > SHOWN && <p className="px-2 py-2 text-caption text-ink-3">{others.length - SHOWN} more: search to find them.</p>}
            {!suits.length && !others.length && <p className="px-2 py-4 text-[13.5px] text-ink-3">No best seller has these words.</p>}
          </div>
          {/* Over the list, which keeps its place under it. */}
          {preview && (
            <div role="group" aria-label={`Photos of ${preview.title}`} className="absolute inset-0 flex flex-col bg-surface">
              <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto">
                {preview.images.map((src) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={src} src={photoAt(src, 1024)} alt="" referrerPolicy="no-referrer" className={`h-full min-w-0 object-contain ${preview.images.length > 1 ? 'w-[calc(50%-4px)] shrink-0' : 'w-full'}`} />
                ))}
              </div>
              <p className="mt-3 text-[14px] text-ink">{preview.title}</p>
              <p className="text-caption text-ink-3">
                {preview.orders} order{preview.orders === 1 ? '' : 's'} in 7 days
              </p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Its photo, left of its name: pressed, the photos show large. */
function Photo({ r, onOpen }: { r: SalesRow; onOpen: () => void }) {
  const [gone, setGone] = useState(false);
  // A server still running older code sends no images: no photo, not a broken page.
  if (!r.images?.[0] || gone) return <span className="size-12 shrink-0 rounded-control bg-subtle" aria-hidden />;
  return (
    <button type="button" onClick={onOpen} aria-label={`See the photos of ${r.title}`} title="See it large" className="size-12 shrink-0 cursor-zoom-in overflow-hidden rounded-control bg-subtle hover:opacity-80">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photoAt(r.images[0], 160)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setGone(true)} className="size-full object-cover" />
    </button>
  );
}
