import { NextResponse } from 'next/server';
import { and, asc, eq, notInArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs, segments } from '@/lib/db/schema';
import { currentPriceSheet } from '@/lib/domain/priceSheet';
import { discardAtReview } from '@/lib/queue/orchestrator';
import { refitForModel } from '@/lib/queue/editorOps';
import { compareFor } from '@/lib/social/compare';
import { shotCosts } from '@/lib/queue/shotCosts';
import { runHome } from '@/lib/social/runHome';
import { reapStranded } from '@/lib/queue/recover';
import { notFound, runInBrand } from '@/lib/api/guard';
import { modelChoiceProblem, normalizeImageChoice, normalizeVideoChoice } from '@/lib/providers/catalog';

/** A run in one of these has finished: there is nothing left to stop. */
const FINISHED = ['ready', 'failed', 'cancelled'];

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  // A run a dead worker left 'running' shows as failed with Retry, even with no worker up (throttled).
  await reapStranded().catch(() => null);

  const run = await runInBrand(id);
  if (!run) return notFound('not found');

  const rows = await db
    .select()
    .from(segments)
    .where(eq(segments.runId, id))
    .orderBy(asc(segments.index));

  // Prices travel with the run so the review can quote a redraw and the
  // videos from the same figures the server charges.
  // What each shot has cost and whether it keeps failing the same way (lib/queue/shotCosts.ts).
  const costs = await shotCosts(id).catch(() => ({}));
  return NextResponse.json({ run, segments: rows, prices: currentPriceSheet(run), costs, home: await runHome(run), compare: run.status === 'ready' ? await compareFor(id, rows).catch(() => null) : null });
}

/**
 * Switch the run's video model (customer feedback 2026-12-01: "switch the video
 * model freely between runs"). Clips made from now on — the first videos after the
 * frame review, a Regenerate, an auto-fix — use it; clips already made stay as they
 * are. Body: { videoProvider: "flow:Veo 3.1 - Fast" | "default" | null }.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  const body = await req.json().catch(() => null);
  if (!body || !('videoProvider' in body) || (body.videoProvider !== null && typeof body.videoProvider !== 'string')) {
    return NextResponse.json({ error: 'Send { videoProvider }: a model id from /api/video-models, or "default".' }, { status: 400 });
  }
  if (run.status === 'failed' || run.status === 'cancelled') {
    return NextResponse.json({ error: `This run is ${run.status} — retry it first.` }, { status: 409 });
  }
  const videoProvider = normalizeVideoChoice(body.videoProvider);
  // Only the new video model is checked: the run's image model being signed out right now must not block the switch.
  const problem = await modelChoiceProblem(null, videoProvider).then((p) =>
    p === 'A real video model needs real starter frames: pick an image model too (the default is mock).' && normalizeImageChoice(run.imageProvider) ? null : p,
  );
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const [row] = await db.update(runs).set({ videoProvider, updatedAt: new Date() }).where(eq(runs.id, id)).returning();
  // Shots still without a clip were planned for the old model's clip length.
  if (videoProvider !== run.videoProvider) await refitForModel(id, run.videoProvider, videoProvider);
  return NextResponse.json({ ok: true, videoProvider: row?.videoProvider ?? null });
}

/** Stop run. Cancellation is cooperative — the worker checks between stages. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  if (FINISHED.includes(run.status)) {
    return NextResponse.json(
      { error: `This run is already ${run.status === 'ready' ? 'finished' : run.status === 'failed' ? 'failed' : 'stopped'} — there is nothing to stop.` },
      { status: 409 },
    );
  }
  // A run parked at the review has no worker to notice the cancellation, so
  // it is closed out — and what was spent settled — right here.
  if (['awaiting_frame_review', 'awaiting_prompt_review'].includes(run.status)) {
    await discardAtReview(id);
    return NextResponse.json({ ok: true });
  }
  await db
    .update(runs)
    .set({ status: 'cancelled', updatedAt: new Date() })
    // Conditional, so a run that finished meanwhile keeps its own status.
    .where(and(eq(runs.id, id), notInArray(runs.status, FINISHED)));
  return NextResponse.json({ ok: true });
}
