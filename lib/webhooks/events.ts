import { absolute, emit } from './index';

/**
 * The events the app's work emits (lib/webhooks), in one place: what each
 * carries and where its links point. Called fire-and-forget (`void …`) by
 *   - lib/notify/runs.ts notifyRun — run.frames_ready / clips_ready / ready / failed
 *     (the orchestrator and lib/render/render.ts, in the worker);
 *   - lib/static/clone.ts resumeClone — static.ready / static.failed (in the app);
 *   - lib/social/batch.ts processBatch — batch.done (in the app).
 * Never throw.
 */

export type RunEventKind = 'frames-ready' | 'clips-ready' | 'video-ready' | 'run-failed';

const RUN_TYPE = {
  'frames-ready': 'run.frames_ready',
  'clips-ready': 'run.clips_ready',
  'video-ready': 'run.ready',
  'run-failed': 'run.failed',
} as const;

export function emitRunEvent(
  kind: RunEventKind,
  run: { id: string; name: string; status: string; brandId?: string | null },
  detail?: string | null,
  extra?: { fileUrl?: string | null; data?: Record<string, unknown> },
): Promise<void> {
  const page = kind === 'video-ready' || kind === 'clips-ready' ? `/editor/${run.id}` : `/runs/${run.id}`;
  return emit(RUN_TYPE[kind], {
    runId: run.id,
    brandId: run.brandId ?? undefined,
    name: run.name,
    status: run.status,
    detail: kind === 'run-failed' ? undefined : detail ?? null,
    ...(kind === 'run-failed' ? { error: detail?.slice(0, 2000) || 'Failed.' } : {}),
    ...(extra?.data ?? {}),
    links: { app: absolute(page), api: absolute(`/api/runs/${run.id}`), file: absolute(extra?.fileUrl) },
  });
}

export function emitStaticEvent(ad: { id: string; name: string; brandId?: string | null; exports?: Record<string, string> | null }, error?: string | null): Promise<void> {
  const files = Object.fromEntries(Object.entries(ad.exports ?? {}).map(([size, url]) => [size, absolute(url)]));
  const first = Object.values(files)[0];
  return emit(error ? 'static.failed' : 'static.ready', {
    staticAdId: ad.id,
    brandId: ad.brandId ?? undefined,
    name: ad.name,
    status: error ? 'failed' : 'ready',
    ...(error ? { error: error.slice(0, 2000) } : { files }),
    links: { app: absolute(`/static/${ad.id}`), api: absolute(`/api/static/${ad.id}`), file: error ? undefined : first },
  });
}

export function emitBatchDone(batch: { id: string; name: string; brandId?: string | null; items: { status: string; error?: string | null }[] }): Promise<void> {
  const created = batch.items.filter((i) => i.status === 'created').length;
  const failed = batch.items.filter((i) => i.status === 'failed').length;
  return emit('batch.done', {
    batchId: batch.id,
    brandId: batch.brandId ?? undefined,
    name: batch.name,
    status: 'done',
    detail: `${created} of ${batch.items.length} runs made${failed ? `, ${failed} failed` : ''} — each waits at its frame review.`,
    counts: { total: batch.items.length, created, failed },
    links: { app: absolute(`/create/batch/${batch.id}`), api: absolute(`/api/social/batches/${batch.id}`) },
  });
}
