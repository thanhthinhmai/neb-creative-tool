'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Checkbox, Field, Input, Modal, Notice, Spinner, Textarea, confirmDialog, toast } from '@/components/ui';

interface Variant {
  id: string;
  name: string;
  status: string;
  label: string | null;
  hook: string | null;
}
interface Hook {
  overlay: string;
  line: string;
  firstShot: string;
  voiced: boolean;
}
interface Draft {
  overlay: string;
  line: string;
  redraw: boolean;
  firstShot: string;
  angle?: string;
}

const STATUS: Record<string, string> = {
  ready: 'ready',
  awaiting_frame_review: 'frames to review',
  approved_plan: 'drawing the first shot',
  approved: 'making the clip',
  failed: 'failed',
};

/** The A/B test a video belongs to: one link per variant, the current one marked. Nothing when it is not in a test. */
export function VariantSwitch({ runId }: { runId: string }) {
  const [list, setList] = useState<Variant[]>([]);
  useEffect(() => {
    void fetch(`/api/runs/${runId}/variants`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setList(j.variants ?? []))
      .catch(() => {});
  }, [runId]);
  if (list.length < 2) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface px-4 py-2.5">
      <span className="mr-1 text-secondary font-medium text-ink-2">A/B · {list.length} openings</span>
      {list.map((v) => (
        <Link
          key={v.id}
          href={`/runs/${v.id}`}
          title={v.hook ?? undefined}
          className={`flex min-w-0 max-w-full items-center gap-1.5 rounded-control border px-2.5 py-1 text-secondary sm:max-w-[280px] ${v.id === runId ? 'border-ink bg-ink text-white' : 'border-line hover:bg-subtle'}`}
        >
          <b className="shrink-0">{v.label}</b>
          <span className="truncate">{v.hook || '—'}</span>
          {v.status !== 'ready' && <span className={`shrink-0 ${v.id === runId ? 'text-white/70' : 'text-ink-3'}`}>· {STATUS[v.status] ?? v.status.replace(/_/g, ' ')}</span>}
        </Link>
      ))}
    </div>
  );
}

/**
 * "Test other openings": suggestions for the first 1–3 seconds (each a
 * different angle), edited, then made as variants that reuse every other shot.
 */
export function HookVariantsButton({ runId }: { runId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [hook, setHook] = useState<Hook | null>(null);
  const [redrawCost, setRedrawCost] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState<'suggest' | 'create' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/runs/${runId}/variants`, { cache: 'no-store' }).catch(() => null);
    const j = r?.ok ? await r.json() : null;
    if (!j) return;
    setHook(j.hook);
    setRedrawCost(j.redrawCost ?? 0);
  }, [runId]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [open, load]);

  async function suggest() {
    setBusy('suggest');
    setError(null);
    const r = await fetch(`/api/runs/${runId}/variants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'suggest', n: 3 }) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setBusy(null);
    if (!r?.ok) return setError(j.error ?? 'Could not write suggestions.');
    setDrafts((j.hooks as Draft[]).map((h) => ({ ...h, redraw: false })));
  }

  const redraws = drafts.filter((d) => d.redraw).length;
  const total = +(redraws * redrawCost).toFixed(2);

  async function create() {
    const ok = await confirmDialog({
      title: `Make ${drafts.length} variant${drafts.length === 1 ? '' : 's'}?`,
      message:
        `Every other shot is reused — nothing is generated again for them.` +
        (hook?.voiced ? ' A new first line is read by the voice (one line each).' : '') +
        (redraws ? ` ${redraws} redrawn first shot${redraws === 1 ? '' : 's'}: about ${total.toFixed(2)}, drawn after you start and made into a clip only after you approve the frame.` : ' No frames or clips are paid for.'),
      confirmLabel: 'Make the variants',
    });
    if (!ok) return;
    setBusy('create');
    setError(null);
    const r = await fetch(`/api/runs/${runId}/variants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create', variants: drafts.map((d) => ({ overlay: d.overlay, line: d.line, redrawFirstShot: d.redraw ? d.firstShot : null })) }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setBusy(null);
    if (!r?.ok) return setError(j.error ?? 'Could not make the variants.');
    toast.success(`${j.ids.length} variant${j.ids.length === 1 ? '' : 's'} made — switch between them at the top of the page.`);
    setOpen(false);
    setDrafts([]);
    router.refresh();
    window.location.reload();
  }

  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        A/B test the opening
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Test other openings"
        description="The first 1–3 seconds, written differently. Each variant is its own video; every other shot is reused."
        width={680}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-caption tabular-nums text-ink-3">{drafts.length ? (redraws ? `≈ ${total.toFixed(2)} for ${redraws} redrawn first shot${redraws === 1 ? '' : 's'}` : 'No frames or clips paid for') : ''}</span>
            <span className="flex gap-2">
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!drafts.length || busy !== null} onClick={() => void create()}>
                {busy === 'create' ? 'Making…' : `Make ${drafts.length || ''} variant${drafts.length === 1 ? '' : 's'}`}
              </Button>
            </span>
          </div>
        }
      >
        {!hook ? (
          <p className="flex items-center gap-2 text-ink-3">
            <Spinner /> Reading the opening…
          </p>
        ) : (
          <div className="space-y-4">
            <div className="rounded-control border border-line bg-subtle px-3.5 py-3 text-secondary break-words">
              <p className="mb-1 text-caption font-medium text-ink-3">Now (A)</p>
              {hook.overlay && <p>On screen: “{hook.overlay}”</p>}
              {hook.line && <p>Says: “{hook.line}”</p>}
              {!hook.overlay && !hook.line && <p className="text-ink-3">No text or voice in the first shot — variants can redraw the first shot.</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void suggest()}>
                {busy === 'suggest' ? 'Writing…' : drafts.length ? 'Suggest again' : 'Suggest 3 openings'}
              </Button>
              <Button size="sm" variant="ghost" disabled={drafts.length >= 5} onClick={() => setDrafts((d) => [...d, { overlay: hook.overlay, line: hook.line, redraw: false, firstShot: hook.firstShot }])}>
                + Write one
              </Button>
            </div>
            {error && <Notice tone="danger">{error}</Notice>}
            {drafts.map((d, i) => (
              <div key={i} className="space-y-2 rounded-control border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2 text-secondary font-medium">
                    Variant {String.fromCharCode(66 + i)}
                    {d.angle && <Badge tone="accent">{d.angle}</Badge>}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setDrafts((l) => l.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                </div>
                {hook.overlay !== '' || d.overlay ? (
                  <Field label="On-screen text">
                    <Input value={d.overlay} onChange={(e) => setDrafts((l) => l.map((x, j) => (j === i ? { ...x, overlay: e.target.value } : x)))} />
                  </Field>
                ) : null}
                {hook.voiced && (
                  <Field label="First spoken line">
                    <Input value={d.line} onChange={(e) => setDrafts((l) => l.map((x, j) => (j === i ? { ...x, line: e.target.value } : x)))} />
                  </Field>
                )}
                <Checkbox
                  label={`Redraw the first shot too (≈ ${redrawCost.toFixed(2)})`}
                  checked={d.redraw}
                  onChange={(e) => setDrafts((l) => l.map((x, j) => (j === i ? { ...x, redraw: e.target.checked } : x)))}
                />
                {d.redraw && (
                  <Textarea rows={2} value={d.firstShot} onChange={(e) => setDrafts((l) => l.map((x, j) => (j === i ? { ...x, firstShot: e.target.value } : x)))} />
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </>
  );
}
