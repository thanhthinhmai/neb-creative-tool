import os from 'node:os';
import { NextResponse } from 'next/server';
import { count, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { jobs, runs, workers } from '@/lib/db/schema';
import { liveWorkers } from '@/lib/queue/heartbeat';
import { isDesktop } from '@/lib/paths';

export const dynamic = 'force-dynamic';

/**
 * Desktop only: restart the worker (it reads restored sign-ins, settings and
 * newer code). Stops the idle workers of this computer; the desktop app starts
 * the worker again within seconds (desktop/main.ts startWorker). Refused while
 * one is busy, so nothing it is making is cut off.
 */
export async function POST() {
  if (!isDesktop()) return NextResponse.json({ error: 'Only the desktop app restarts the worker; elsewhere restart npm run worker.' }, { status: 400 });
  const live = await liveWorkers();
  if (!live.length) return NextResponse.json({ error: 'No worker is running; the app starts it again by itself.' }, { status: 409 });
  const busy = live.find((w) => w.busyWith);
  if (busy) return NextResponse.json({ error: `The worker is busy (${busy.busyWith}). Restart it when it is idle.` }, { status: 409 });
  let stopped = 0;
  for (const w of live) {
    const [host, pid] = [w.id.slice(0, w.id.lastIndexOf(':')), Number(w.id.slice(w.id.lastIndexOf(':') + 1))];
    if (host !== os.hostname() || !pid) continue;
    try {
      process.kill(pid);
      // Its heartbeat would read "running" for 30 more seconds; the new worker writes its own row.
      await db.delete(workers).where(eq(workers.id, w.id));
      stopped++;
    } catch {}
  }
  if (!stopped) return NextResponse.json({ error: 'Could not stop the worker.' }, { status: 500 });
  return NextResponse.json({ ok: true, stopped });
}

/**
 * Settings › Worker: the workers alive now (heartbeats), what waits in the
 * queue, and the latest jobs. `desktop`: the app runs the worker itself, so
 * POST below can restart it; elsewhere it is started in a terminal.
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
    desktop: isDesktop(),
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
