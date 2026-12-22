import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db';
import { jobs, runs, segments, socialProjects } from '../db/schema';
import { liveWorkers, WORKER_STALE_MS } from './heartbeat';
import { markStranded } from './orchestrator';
import { restoreAfterCancel } from './editorOps';

/**
 * Work a dead worker left behind. A worker killed in the middle (closed
 * terminal, crash, a laptop asleep, an old worker stopped on Windows) leaves
 * its run "running" and its job "running" for ever: the video could neither be
 * finished, approved ("a frame is still being redrawn") nor deleted ("still
 * being made").
 *
 * Every live worker says what it is on ("run <id>" / "job <id>") in its
 * heartbeat. Running work that no live worker is on, and that has not moved
 * for a while, was stranded:
 *   runs   → failed, its shots left "working" put back, with a reason; the
 *            run page offers Retry (what was made is kept)
 *   jobs   → failed; the shot it was making keeps what it had
 *   drafts → a run that never finished being created (a crash part-way) and
 *            that no project points at → failed, so it can be deleted
 * Called by the worker when it starts and every minute, and when a run page is
 * read (so stranded work shows even with no worker running).
 */

/** Grace after the last update before running work counts as stranded. */
const GRACE_MS = WORKER_STALE_MS * 3;
/** A run still "draft" this long after it was made never finished being created. */
const DRAFT_MS = 10 * 60_000;

export const STRANDED = 'The worker stopped while this video was being made (closed or crashed). Press Retry to continue — what was already made is kept.';

let lastSweep = 0;

export async function reapStranded(opts: { force?: boolean } = {}): Promise<{ runs: number; jobs: number; drafts: number }> {
  if (!opts.force && Date.now() - lastSweep < 30_000) return { runs: 0, jobs: 0, drafts: 0 };
  lastSweep = Date.now();
  const live = await liveWorkers();
  // What each live worker is busy with: parts joined by " · ", each "run <id>", "runs <id> <id> …",
  // "job <id>" or "jobs <id> <id> …" (a worker runs several videos and jobs at once,
  // scripts/worker.ts) — each run and job named counts as alive.
  const busy = new Set<string>();
  for (const b of live.map((w) => w.busyWith)) {
    if (!b) continue;
    for (const part of b.split(' · ')) {
      const [word, ...ids] = part.trim().split(/\s+/);
      const kind = word === 'runs' ? 'run' : word === 'jobs' ? 'job' : word;
      for (const id of ids) busy.add(`${kind} ${id}`);
    }
  }
  const before = new Date(Date.now() - GRACE_MS);

  const runRows = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.status, 'running'), lt(runs.updatedAt, before)));
  let reapedRuns = 0;
  for (const r of runRows) {
    if (busy.has(`run ${r.id}`)) continue;
    await markStranded(r.id, STRANDED).catch(() => {});
    reapedRuns++;
  }

  const jobRows = await db
    .select({ id: jobs.id, segmentId: jobs.segmentId })
    .from(jobs)
    .where(and(eq(jobs.status, 'running'), lt(jobs.startedAt, before)));
  let reapedJobs = 0;
  for (const j of jobRows) {
    if (busy.has(`job ${j.id}`)) continue;
    await db.update(jobs).set({ status: 'failed', finishedAt: new Date(), error: STRANDED }).where(and(eq(jobs.id, j.id), eq(jobs.status, 'running')));
    if (j.segmentId) await restoreAfterCancel(j.segmentId).catch(() => {});
    reapedJobs++;
  }

  // Drafts no project points at, older than DRAFT_MS.
  const draftRows = await db
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.status, 'draft'),
        // Only reference/template runs (voiceId 'social'): a script wizard's draft waits on purpose for its estimate to be confirmed.
        eq(runs.voiceId, 'social'),
        lt(runs.createdAt, new Date(Date.now() - DRAFT_MS)),
        sql`NOT EXISTS (SELECT 1 FROM ${socialProjects} WHERE ${socialProjects.runId} = ${runs.id})`,
        sql`NOT EXISTS (SELECT 1 FROM ${segments} WHERE ${segments.runId} = ${runs.id} AND ${segments.state} <> 'planned')`,
      ),
    );
  if (draftRows.length) {
    await db
      .update(runs)
      .set({ status: 'failed', error: 'This video was never finished being created. Delete it and create it again.', finishedAt: new Date(), updatedAt: new Date() })
      .where(inArray(runs.id, draftRows.map((d) => d.id)));
  }
  return { runs: reapedRuns, jobs: reapedJobs, drafts: draftRows.length };
}
