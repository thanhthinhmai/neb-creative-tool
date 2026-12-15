import { NextResponse, after } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { conversations, editProjects, jobs, runs, segments, socialProjects } from '@/lib/db/schema';
import { discardAtReview } from '@/lib/queue/orchestrator';
import { currentUser } from '@/lib/auth/server';
import { mayChange, NOT_YOURS } from '@/lib/library/creator';
import { filesOfRun, freeFiles } from '@/lib/library/files';
import { requestViewer } from '@/lib/api/guard';
import { runVisible } from '@/lib/channels/access';

/** A run still being made: deleting it would pull the rows from under the worker. */
const RESTING = new Set(['ready', 'failed', 'cancelled', 'awaiting_frame_review', 'awaiting_prompt_review']);
const REVIEW = new Set(['awaiting_frame_review', 'awaiting_prompt_review']);
/** A run left in draft this long, with nothing running, never got going (a crash while it was built): deletable. */
const STUCK_DRAFT_MS = 15 * 60_000;

async function load(id: string) {
  const brand = await currentBrand();
  const [run] = await db
    .select({ status: runs.status, brandId: runs.brandId, createdBy: runs.createdBy, updatedAt: runs.updatedAt, name: runs.name })
    .from(runs)
    .where(eq(runs.id, id));
  if (!run || run.brandId !== brand?.id) return null;
  // A member's direct call on a video they cannot see answers as missing (lib/channels/access.ts).
  return (await runVisible(await requestViewer(), id)) ? run : null;
}

/**
 * Delete a video: the run (its shots, timeline and jobs go with it) and the
 * plan it was made from. Templates saved from it keep their own copy of the
 * recipe. Its files that nothing else uses (clips, frames, voice, exports —
 * not what a template or another video still shows) go to the trash, emptied
 * for good after a week (lib/library/files.ts).
 * The owner deletes anything; a member only the videos they made.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await load(id);
  if (!run) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), run.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  const busy = await db
    .select({ id: segments.id })
    .from(segments)
    .where(and(eq(segments.runId, id), inArray(segments.state, ['queued', 'frame_working', 'video_working'])))
    .limit(1);
  const running = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.runId, id), inArray(jobs.status, ['queued', 'running'])))
    .limit(1);
  const stuckDraft = run.status === 'draft' && Date.now() - run.updatedAt.getTime() > STUCK_DRAFT_MS && !busy.length && !running.length;
  if ((!RESTING.has(run.status) && !stuckDraft) || busy.length) {
    return NextResponse.json({ error: 'This video is still being made — stop it on its page first, then delete it.' }, { status: 409 });
  }
  const files = await filesOfRun(id);
  // A run parked at the review still holds its quote: settled (what the vendors billed is kept) before it goes.
  if (REVIEW.has(run.status)) await discardAtReview(id);
  await db.delete(socialProjects).where(eq(socialProjects.runId, id));
  // An Edit video project lives on this run: it goes too, with its chat (as when deleted on Edit video).
  const edits = await db.delete(editProjects).where(eq(editProjects.runId, id)).returning({ conversationId: editProjects.conversationId });
  for (const e of edits) if (e.conversationId) await db.delete(conversations).where(eq(conversations.id, e.conversationId));
  await db.delete(runs).where(eq(runs.id, id));
  // After the answer: checking every table for the files takes a moment.
  after(() =>
    freeFiles(files)
      .then((r) => r.going.length && console.log(`[library] deleted video ${id}: ${r.going.length} files (${(r.bytes / 1048576).toFixed(1)} MB) to the trash`))
      .catch((err) => console.warn('[library] freeing files:', err instanceof Error ? err.message : err)),
  );
  return NextResponse.json({ ok: true, files: files.length });
}

/** Rename a video: { name }. Its plan (Social project) or Edit video project takes the same name. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await load(id);
  if (!run) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), run.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const name = String(body?.name ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  if (!name) return NextResponse.json({ error: 'Give it a name.' }, { status: 400 });
  await db.update(runs).set({ name, updatedAt: new Date() }).where(eq(runs.id, id));
  await db.update(socialProjects).set({ name }).where(eq(socialProjects.runId, id));
  await db.update(editProjects).set({ name: name.slice(0, 120) }).where(eq(editProjects.runId, id));
  return NextResponse.json({ ok: true, name });
}
