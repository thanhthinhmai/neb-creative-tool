'use client';

import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Checkbox, List, ListRow, Modal, Notice, Spinner, toast } from '@/components/ui';

interface Version {
  id: string;
  url: string;
  aspectRatio: string;
  native: boolean;
  fit: 'native' | 'crop' | 'blur';
  durationS: number | null;
  speed: number | null;
  placeholders: number;
  createdAt: string;
  current: boolean;
}
interface State {
  name: string;
  aspectRatio: string;
  current: string | null;
  versions: Version[];
  ratios: { ratio: string; own: boolean; fit: 'native' | 'crop' | 'blur'; latest: string | null }[];
  rendering: { status: string; ratios: string[] } | null;
  lastError: string | null;
}

const FIT: Record<string, string> = {
  crop: 'cropped to fill — top and bottom trimmed',
  blur: 'whole picture over a blurred fill — nothing cut',
  native: 'its own format',
};

/**
 * A video's exports and formats (/api/runs/:id/exports): every export kept,
 * with download and "make current"; the same video in 4:5, 1:1 and 16:9,
 * rendered from the same clips (free, on this computer).
 */
export function ExportsPanel({ runId, onCurrentChanged }: { runId: string; onCurrentChanged?: () => void }) {
  const [s, setS] = useState<State | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`/api/runs/${runId}/exports`, { cache: 'no-store' }).catch(() => null);
    if (r?.ok) setS(await r.json());
  }, [runId]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);
  // While the worker renders, look again every few seconds.
  useEffect(() => {
    if (!s?.rendering) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [s?.rendering, load]);

  async function render() {
    setBusy(true);
    const r = await fetch(`/api/runs/${runId}/exports`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ratios: [...pick] }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r?.ok) return toast(j.error ?? 'Could not start the export.', { tone: 'error' });
    setPick(new Set());
    setS(j);
    toast(`Rendering ${[...pick].join(', ')} — they appear below when ready (needs the worker).`);
  }

  async function makeCurrent(v: Version) {
    const r = await fetch(`/api/runs/${runId}/exports`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ versionId: v.id }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) return toast(j.error ?? 'Could not change it.', { tone: 'error' });
    setS(j);
    onCurrentChanged?.();
    toast('That export is the current one again — the editor, library and review link show it.');
  }

  if (!s) return <p className="flex items-center gap-2 text-[13.5px] text-ink-3"><Spinner /> Reading the exports…</p>;
  const others = s.ratios.filter((r) => !r.own);
  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 text-[14.5px] font-semibold">Other formats</h3>
        <p className="mb-3 text-[13px] text-ink-3">The same clips, captions and text laid out again for each size. Free — rendered on this computer by the worker.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {others.map((r) => (
            <label key={r.ratio} className="flex cursor-pointer items-start gap-2.5 rounded-control border border-line px-3 py-2.5 hover:bg-subtle">
              <Checkbox
                checked={pick.has(r.ratio)}
                disabled={Boolean(s.rendering)}
                onChange={(e) => {
                  const n = new Set(pick);
                  if (e.target.checked) n.add(r.ratio);
                  else n.delete(r.ratio);
                  setPick(n);
                }}
              />
              <span className="min-w-0">
                <span className="block text-[14px] font-medium">{r.ratio}</span>
                <span className="block text-[12.5px] leading-snug text-ink-3">{FIT[r.fit]}</span>
                {r.latest && <span className="mt-1 block text-[12.5px] text-success">✓ made</span>}
              </span>
            </label>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Button variant="primary" size="sm" disabled={!pick.size || busy || Boolean(s.rendering)} onClick={() => void render()}>
            {s.rendering ? 'Rendering…' : `Render ${pick.size || ''} format${pick.size === 1 ? '' : 's'}`}
          </Button>
          {s.rendering && (
            <span className="flex items-center gap-2 text-[13px] text-ink-3">
              <Spinner /> {s.rendering.status === 'queued' ? 'Waiting for the worker' : 'Rendering'} {s.rendering.ratios.join(', ')}
            </span>
          )}
        </div>
        {s.lastError && <Notice tone="danger" className="mt-3">Last export failed: {s.lastError}</Notice>}
      </section>

      <section>
        <h3 className="mb-2 text-[14.5px] font-semibold">Every export</h3>
        {!s.versions.length ? (
          <p className="text-[13.5px] text-ink-3">
            {s.current ? 'This video was exported before versions were kept. Its next export starts the history.' : 'Not exported yet.'}
          </p>
        ) : (
          <List bordered>
            {s.versions.map((v) => (
              <ListRow
                key={v.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums">{new Date(v.createdAt).toLocaleString()}</span>
                    <Badge tone={v.native ? 'neutral' : 'accent'}>{v.aspectRatio}</Badge>
                    {v.current && <Badge tone="success">Current</Badge>}
                  </span>
                }
                meta={[
                  v.durationS ? `${v.durationS.toFixed(1)}s` : null,
                  v.speed && v.speed !== 1 ? `${v.speed}x` : null,
                  v.native ? null : FIT[v.fit],
                  v.placeholders ? `${v.placeholders} placeholder shot(s)` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                actions={
                  <span className="flex gap-2">
                    {v.native && !v.current && (
                      <Button size="sm" variant="ghost" onClick={() => void makeCurrent(v)}>
                        Make current
                      </Button>
                    )}
                    <Button size="sm" href={`/api/runs/${runId}/exports/${v.id}`} external>
                      Download
                    </Button>
                  </span>
                }
              />
            ))}
          </List>
        )}
      </section>
    </div>
  );
}

/** A button that opens the exports and formats of a video in a dialog. */
export function ExportsButton({ runId, onCurrentChanged, className }: { runId: string; onCurrentChanged?: () => void; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" className={className} onClick={() => setOpen(true)}>
        Formats &amp; versions
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Formats & versions" description="Download any export, put an earlier one back, or make the same video in other sizes." width={640}>
        {open && <ExportsPanel runId={runId} onCurrentChanged={onCurrentChanged} />}
      </Modal>
    </>
  );
}
