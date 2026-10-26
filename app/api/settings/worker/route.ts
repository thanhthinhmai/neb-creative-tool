import { NextResponse } from 'next/server';
import { count, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { jobs, runs } from '@/lib/db/schema';
import { liveWorkers } from '@/lib/queue/heartbeat';

export const dynamic = 'force-dynamic';

/**
 * Settings › Worker, read-only: the workers alive now (heartbeats), what waits
 * in the queue, and the latest jobs. Nothing here starts or stops a worker.
 */
export async function GET() {
  const [live, runCounts, jobCounts, recent] = await Promise.all([
    liveWorkers(),
    db
      .select({ status: runs.status, n: count() })
      .from(runs)
      .where(inArray(runs.status, ['queued', 'approved', 'approved_plan']))
      .groupBy(runs.status),
    db
      .select({ status: jobs.status, n: count() })
      .from(jobs)
      .where(inArray(jobs.status, ['queued', 'running']))
      .groupBy(jobs.status),
    db
      .select({
        id: jobs.id,
        kind: jobs.kind,
        status: jobs.status,
        error: jobs.error,
        runId: jobs.runId,
        runName: runs.name,
        createdAt: jobs.createdAt,
        startedAt: jobs.startedAt,
        finishedAt: jobs.finishedAt,
      })
      .from(jobs)
      .leftJoin(runs, eq(runs.id, jobs.runId))
      .orderBy(desc(jobs.createdAt))
      .limit(20),
  ]);
  const runsBy = Object.fromEntries(runCounts.map((r) => [r.status, r.n]));
  const jobsBy = Object.fromEntries(jobCounts.map((r) => [r.status, r.n]));
  return NextResponse.json({
    workers: live.map((w) => ({ id: w.id, role: w.role, busyWith: w.busyWith, beatAt: w.beatAt })),
    queue: {
      runsQueued: runsBy.queued ?? 0,
      runsApproved: (runsBy.approved ?? 0) + (runsBy.approved_plan ?? 0),
      jobsQueued: jobsBy.queued ?? 0,
      jobsRunning: jobsBy.running ?? 0,
    },
    // Errors are vendor messages; keys are never part of them, but keep them short.
    jobs: recent.map((j) => ({ ...j, error: j.error ? j.error.slice(0, 300) : null })),
  });
}
