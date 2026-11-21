import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs, segments } from '@/lib/db/schema';
import { notFound, runInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

const REVIEWABLE = ['awaiting_frame_review', 'awaiting_prompt_review'];

/**
 * Approve the frame review: hand the run back to the worker to make the
 * videos. Status 'approved' is what the worker claims to RESUME a run rather
 * than start it over (see scripts/worker.ts).
 */
async function postHandler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  if (!REVIEWABLE.includes(run.status)) {
    return NextResponse.json(
      { error: `This run is ${run.status.replace(/_/g, ' ')}, not waiting for review.` },
      { status: 409 },
    );
  }

  // A redraw still in flight would be animated from whichever frame won the race.
  const busy = await db
    .select({ id: segments.id })
    .from(segments)
    .where(and(eq(segments.runId, id), inArray(segments.state, ['queued', 'frame_working'])))
    .limit(1);
  if (busy.length) {
    return NextResponse.json(
      { error: 'A frame is still being redrawn. Approve once it is done.' },
      { status: 409 },
    );
  }
  // The auto-fix or the QC agent at work: it may queue a redraw a moment from now, and the clips
  // would then be made from frames it is replacing. Its own approval (autopilot) does not come here.
  // A "working" not touched for 30 minutes is a crashed one and does not block.
  const fix = (run.qcRounds as { autoFix?: { state: string; at: string } | null } | null)?.autoFix;
  if (fix?.state === 'working' && Date.now() - new Date(fix.at).getTime() < 30 * 60_000) {
    return NextResponse.json(
      { error: 'The auto-fix / QC agent is still checking and redrawing the frames. Approve once it is done.' },
      { status: 409 },
    );
  }

  // A plan-only review (runs from before the checkpoint moved) has no frames
  // yet: approving it draws them and stops again, rather than going straight
  // to paid videos nobody has looked at.
  const next = run.status === 'awaiting_prompt_review' ? 'approved_plan' : 'approved';

  // Conditional on the status, so a double click cannot queue it twice.
  const [updated] = await db
    .update(runs)
    .set({ status: next, updatedAt: new Date() })
    .where(and(eq(runs.id, id), inArray(runs.status, REVIEWABLE)))
    .returning({ id: runs.id });
  if (!updated) return NextResponse.json({ error: 'already approved' }, { status: 409 });
  return NextResponse.json({ ok: true });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
