'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, Notice, PageHeader, PageShell, Spinner, confirmDialog, toast } from '@/components/ui';

interface Item {
  productName: string;
  link?: string | null;
  videoLink?: string | null;
  photoLinks?: string[];
  autoApprove?: boolean | null;
  photos: { url: string }[];
  status: 'queued' | 'preparing' | 'created' | 'failed';
  error?: string | null;
  projectId?: string | null;
  run: { id: string; name: string; status: string; error: string | null; estimate: { total: number } | null; actualUsd: number | null } | null;
}
interface Batch {
  id: string;
  name: string;
  templateName: string | null;
  kind?: 'template' | 'import';
  options?: Record<string, string | null>;
  status: 'running' | 'done' | 'stopped';
  running: boolean;
  estimateTotal: number | null;
  items: Item[];
  createdAt: string;
  /** Products of this batch whose videos this member may not see (left out of items). */
  hiddenItems?: number;
  /** Stop / Resume: the one who started it and the owner. */
  mayControl?: boolean;
}
interface Seg {
  id: string;
  index: number;
  frameUrl: string | null;
  frameQc: { verdict?: string } | null;
}

const RUN_LABEL: Record<string, { text: string; tone: 'neutral' | 'accent' | 'success' | 'warn' | 'danger' }> = {
  queued: { text: 'Waiting for the worker', tone: 'neutral' },
  approved_plan: { text: 'Drawing frames', tone: 'accent' },
  awaiting_frame_review: { text: 'Frames to review', tone: 'warn' },
  approved: { text: 'Making clips', tone: 'accent' },
  running: { text: 'Working', tone: 'accent' },
  ready: { text: 'Ready', tone: 'success' },
  failed: { text: 'Failed', tone: 'danger' },
  cancelled: { text: 'Stopped', tone: 'neutral' },
};

/** The frames of one run waiting for review, small, with Approve here and Redraw on its page. */
function FrameReview({ runId, estimate, onApproved }: { runId: string; estimate: number | null; onApproved: () => void }) {
  const [segs, setSegs] = useState<Seg[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch(`/api/runs/${runId}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => setSegs(j?.segments ?? []))
      .catch(() => setSegs([]));
  }, [runId]);

  async function approve() {
    const ok = await confirmDialog({
      title: 'Approve these frames?',
      message: `The clips are made from them next${estimate ? ` (this video's estimate: ${estimate.toFixed(2)})` : ''}. To redraw a frame first, open the video.`,
      confirmLabel: 'Approve and make clips',
    });
    if (!ok) return;
    setBusy(true);
    const r = await fetch(`/api/runs/${runId}/approve`, { method: 'POST' }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r?.ok) return toast(j.error ?? 'Could not approve.', { tone: 'error' });
    toast.success('Approved — the clips are made next.');
    onApproved();
  }

  if (!segs) return <Spinner />;
  const flagged = segs.filter((s) => s.frameQc?.verdict && s.frameQc.verdict !== 'ok').length;
  return (
    <div className="mt-3">
      <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1">
        {segs.map((s) =>
          s.frameUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={s.id}
              src={s.frameUrl}
              alt={`Shot ${s.index + 1}`}
              className={`h-28 w-auto shrink-0 rounded-control border ${s.frameQc?.verdict && s.frameQc.verdict !== 'ok' ? 'border-warn-line ring-2 ring-warn-line' : 'border-line'}`}
            />
          ) : (
            <span
              key={s.id}
              className="grid h-28 w-16 shrink-0 place-items-center rounded-control border border-dashed border-line-strong text-caption text-ink-3"
            >
              {s.index + 1}
            </span>
          ),
        )}
      </div>
      {flagged > 0 && (
        <p className="mt-1.5 text-[13px] text-warn">
          {flagged} frame{flagged === 1 ? '' : 's'} flagged by the check — look before approving.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void approve()}>
          {busy ? 'Approving…' : 'Approve frames'}
        </Button>
        <Button size="sm" href={`/runs/${runId}`}>
          Review &amp; redraw
        </Button>
      </div>
    </div>
  );
}

/**
 * A batch (/create/batch/:id): each product, where its video is, and the
 * frames waiting for review — approved one video at a time, never all at once.
 */
export function BatchView({ id }: { id: string }) {
  const [b, setB] = useState<Batch | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/social/batches/${id}`, { cache: 'no-store' }).catch(() => null);
    const j = r ? await r.json().catch(() => null) : null;
    if (r?.ok && j?.batch) setB(j.batch);
    else setError(j?.error ?? 'Could not read the batch.');
  }, [id]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 5000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  async function act(action: 'stop' | 'resume') {
    if (
      action === 'stop' &&
      !(await confirmDialog({ title: 'Stop the batch?', message: 'Products not started yet are not made. Videos already made stay.', confirmLabel: 'Stop' }))
    )
      return;
    const r = await fetch(`/api/social/batches/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok) setB(j.batch);
    else toast(j.error ?? 'Could not change the batch.', { tone: 'error' });
  }

  if (error)
    return (
      <PageShell width="wide">
        <Notice tone="danger">{error}</Notice>
      </PageShell>
    );
  if (!b)
    return (
      <PageShell width="wide">
        <p className="flex items-center gap-2 text-ink-3">
          <Spinner /> Reading the batch…
        </p>
      </PageShell>
    );

  const counts = {
    review: b.items.filter((i) => i.run?.status === 'awaiting_frame_review').length,
    ready: b.items.filter((i) => i.run?.status === 'ready').length,
    failed: b.items.filter((i) => i.status === 'failed' || i.run?.status === 'failed').length,
    waiting: b.items.filter((i) => i.status === 'queued' || i.status === 'preparing').length,
  };
  // Left "running" by an app restart: nothing works on it until Resume is pressed (reading the page never restarts it).
  const interrupted = b.status === 'running' && !b.running;

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow={b.kind === 'import' ? 'Video Ads · import' : 'Video Ads · batch'}
        title={<span className="block break-words">{b.name}</span>}
        description={
          b.kind === 'import'
            ? b.items.length === 1
              ? '1 video from a file. It waits at its frame review unless it approves its own frames.'
              : `${b.items.length} videos from a file, made one at a time: the next one starts when the one before waits at its frame review.`
            : `${b.items.length} products from ${b.templateName ? `“${b.templateName}”` : 'a template'}${b.estimateTotal ? ` · estimated ${b.estimateTotal.toFixed(2)}` : ''}. Each video stops at its frame review.`
        }
        back={{ href: '/create/batch', label: 'Batches' }}
        actions={
          b.mayControl === false ? null : interrupted ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => void act('resume')}>
                Resume
              </Button>
              <Button variant="secondary" onClick={() => void act('stop')}>
                Stop the batch
              </Button>
            </div>
          ) : b.status === 'running' ? (
            <Button variant="secondary" onClick={() => void act('stop')}>
              Stop the batch
            </Button>
          ) : counts.waiting > 0 ? (
            <Button variant="secondary" onClick={() => void act('resume')}>
              Resume
            </Button>
          ) : null
        }
      />

      {interrupted && (
        <Notice tone="warn" className="mb-4">
          This batch was interrupted (the app restarted).{counts.waiting > 0 ? ` ${counts.waiting} product${counts.waiting === 1 ? '' : 's'} not finished yet.` : ''} Press Resume to carry on — that starts the paid work again.
        </Notice>
      )}

      {(b.hiddenItems ?? 0) > 0 && (
        <Notice tone="info" className="mb-4">
          Only the videos of this batch you can open are shown: {b.hiddenItems} more {b.hiddenItems === 1 ? 'is' : 'are'} someone else&apos;s. Stop and Resume are for the person who started it.
        </Notice>
      )}

      <div className="mb-5 flex flex-wrap gap-2">
        {counts.waiting > 0 && <Badge tone={interrupted ? 'neutral' : 'accent'}>{counts.waiting} {interrupted ? 'waiting' : 'being prepared'}</Badge>}
        {counts.review > 0 && <Badge tone="warn">{counts.review} frames to review</Badge>}
        {counts.ready > 0 && <Badge tone="success">{counts.ready} ready</Badge>}
        {counts.failed > 0 && <Badge tone="danger">{counts.failed} failed</Badge>}
        {b.status === 'stopped' && <Badge>Stopped</Badge>}
      </div>

      <div className="space-y-3">
        {b.items.map((it, i) => {
          const label = it.run ? (RUN_LABEL[it.run.status] ?? { text: it.run.status.replace(/_/g, ' '), tone: 'neutral' as const }) : null;
          return (
            <Card key={i} padded={false} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
                  {it.photos[0] ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={it.photos[0].url} alt="" className="size-12 shrink-0 rounded-control border border-line object-cover" />
                  ) : (
                    <span className="size-12 shrink-0 rounded-control bg-subtle" />
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-medium" title={it.productName}>
                      {it.productName || it.link}
                    </p>
                    <p className="truncate text-caption text-ink-3" title={it.link ?? undefined}>
                      {it.link ??
                        (!it.photos.length && it.photoLinks?.length
                          ? `${it.photoLinks.length} photo link${it.photoLinks.length === 1 ? '' : 's'}`
                          : `${it.photos.length} photo${it.photos.length === 1 ? '' : 's'}`)}
                    </p>
                    {it.videoLink && (
                      <p className="truncate text-caption text-ink-3" title={it.videoLink}>
                        Reference: {it.videoLink}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {it.status === 'queued' && <Badge>{b.kind === 'import' ? 'In the queue' : 'Not started'}</Badge>}
                  {(it.autoApprove ?? b.options?.autoApprove === 'yes') && b.kind === 'import' && (
                    <Badge tone="accent" title="Approve is pressed for you as soon as it can be (checks and fixes done); the clips are then made">
                      Auto approve
                    </Badge>
                  )}
                  {it.status === 'preparing' && (
                    <Badge tone="accent">
                      <Spinner /> Preparing
                    </Badge>
                  )}
                  {it.status === 'failed' && <Badge tone="danger">Failed</Badge>}
                  {label && <Badge tone={label.tone}>{label.text}</Badge>}
                  {it.run && (
                    <Button size="sm" variant="ghost" href={it.run.status === 'ready' ? `/editor/${it.run.id}` : `/runs/${it.run.id}`}>
                      Open
                    </Button>
                  )}
                </div>
              </div>
              {(it.error || it.run?.error) && <p className="mt-2 break-words text-[13.5px] text-danger">{it.error ?? it.run?.error}</p>}
              {it.run?.status === 'awaiting_frame_review' && (
                <FrameReview runId={it.run.id} estimate={it.run.estimate?.total ?? null} onApproved={() => void load()} />
              )}
              {it.projectId && it.status === 'failed' && (
                <Link href={`/social/${it.projectId}`} className="mt-2 inline-block text-[13.5px] font-medium text-accent hover:underline">
                  Open the project to try again →
                </Link>
              )}
            </Card>
          );
        })}
      </div>
    </PageShell>
  );
}
