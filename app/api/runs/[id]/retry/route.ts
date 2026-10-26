import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs, segments } from '@/lib/db/schema';
import { notFound, runInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * Retry a failed or stopped video: it goes back to the worker and carries on
 * from what it already has — frames and clips already made are kept, nothing
 * is redone that exists.
 *
 * Approval-only review holds: if any frame is missing, the worker draws only
 * the missing frames and stops at the frame review again (approved_plan).
 * Only a run whose frames are all there and that was already approved goes
 * straight on to the clips still missing (approved). A clip whose vendor job
 * had started when the run died is made again here — on the user's click.
 */
async function postHandler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  if (!['failed', 'cancelled'].includes(run.status)) {
    return NextResponse.json({ error: `It is ${run.status.replace(/_/g, ' ')} — only a failed or stopped video can be retried.` }, { status: 409 });
  }
  const rows = await db.select().from(segments).where(eq(segments.runId, id));
  if (!rows.length) return NextResponse.json({ error: 'This video has no shots to continue from — create it again.' }, { status: 409 });

  const stages = (run.stages ?? {}) as Record<string, { state?: string } | undefined>;
  // Past the frame review: its clips stage started, or some clip exists.
  const approvedBefore = (stages.videos?.state && stages.videos.state !== 'waiting') || rows.some((r) => r.videoUrl);
  const missingFrames = rows.some((r) => !r.frameUrl);
  const next = !missingFrames && approvedBefore ? 'approved' : 'approved_plan';

  // Shots left "working" by a dead worker are free again.
  await db
    .update(segments)
    .set({ state: 'needs_review', updatedAt: new Date() })
    .where(and(eq(segments.runId, id), inArray(segments.state, ['frame_working', 'video_working'])));
  await db
    .update(runs)
    .set({ status: next, error: null, finishedAt: null, updatedAt: new Date() })
    .where(eq(runs.id, id));
  return NextResponse.json({
    ok: true,
    status: next,
    note: next === 'approved' ? 'The missing clips will be made; nothing else is redone.' : 'The missing frames will be drawn, then it stops for your review again.',
  });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
