/**
 * Worker. Start with: npm run worker
 *
 * Claims two kinds of work, both with SELECT ... FOR UPDATE SKIP LOCKED, so you
 * can run several worker processes against one database and nothing is ever
 * picked up twice:
 *
 *   jobs — single-clip fixes from the editor. Interactive: somebody is watching
 *          a spinner. Claimed first.
 *   runs — full Script to Ads pipelines. Minutes long.
 *
 * Deliberately a separate process from the web app. Both kinds of work cost real
 * money the moment they start, and with a real vendor a single video generation
 * runs for minutes — far past any HTTP timeout. The web app only ever writes
 * `queued`; this is what moves it.
 *
 * WORKER_ROLE=jobs|runs|all lets you split the pools, so a 9-minute run cannot
 * make someone wait to fix one clip.
 *
 * Jobs run several at a time (Settings › Pacing › At the same time, or WORKER_JOBS; default 4): the auto-fix and the QC
 * agent queue one job per shot, and one at a time a 4-shot fix took 8 minutes
 * where Flow could make 2 clips at once per account (2026-11-18). Each vendor
 * keeps its own limit inside (Flow: FLOW_SLOTS per account and its pace; the
 * ChatGPT / Grok windows one job each), claimJob never starts two jobs of one
 * shot, and the auto-fix sweeps one run at a time.
 *
 * Runs (the full pipeline) go on beside the jobs, several at a time (Settings › Pacing ›
 * Videos at once, or WORKER_RUNS; default 2). Until 2026-12-18 a run was taken only when
 * no job ran and held the worker to the end, so an approved video waited for another
 * video's remakes and remakes waited for its clips. claim.ts keeps one video's run and
 * its own jobs apart: a run waits for its queued or running jobs, a job for its running run.
 */
import { eq } from 'drizzle-orm';
import { db } from '../lib/db';
import { jobs } from '../lib/db/schema';
import { pool } from '../lib/db';
import { claimJob, claimRun, type RunClaim } from '../lib/queue/claim';
import { executeRun, resumeRun } from '../lib/queue/orchestrator';
import { runJob } from '../lib/queue/editorOps';
import { autoFixRun, orphanedReviews } from '../lib/queue/autoFix';
import { atOnce } from '../lib/accounts/atOnce';
import { setBusy, startHeartbeat, stopHeartbeat } from '../lib/queue/heartbeat';
import { reapStranded } from '../lib/queue/recover';
import { withRunStep } from '../lib/runMetrics';

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 1000);
const ROLE = (process.env.WORKER_ROLE ?? 'all') as 'all' | 'jobs' | 'runs';
let stopping = false;

/** Jobs running in this process. */
const running = new Map<string, Promise<void>>();
/** Runs (the full pipeline) going on in this process, beside the jobs. */
const runningRuns = new Map<string, Promise<void>>();
/** The auto-fix sweep of each run, one at a time: two jobs of a run can end together. */
const sweeps = new Map<string, Promise<void>>();

function showBusy(): void {
  // Every running job's full id: lib/queue/recover.ts reapStranded spares only the jobs a live
  // worker names here ("job <id>" for one, "jobs <id> <id> …" for several). Short ids made it
  // fail jobs that were running (2026-11-18, run b71bc4bc). Runs the same way, parts joined by " · ".
  const name = (one: string, ids: string[]) => (ids.length === 1 ? `${one} ${ids[0]}` : `${one}s ${ids.join(' ')}`);
  const runIds = [...runningRuns.keys()];
  const jobIds = [...running.keys()];
  const parts = [...(runIds.length ? [name('run', runIds)] : []), ...(jobIds.length ? [name('job', jobIds)] : [])];
  setBusy(parts.length ? parts.join(' · ') : null, ROLE);
}

function sweepAfter(runId: string): Promise<void> {
  const next = (sweeps.get(runId) ?? Promise.resolve()).then(() => withRunStep(runId, 'autofix', () => autoFixRun(runId)));
  sweeps.set(runId, next);
  void next.finally(() => sweeps.get(runId) === next && sweeps.delete(runId));
  return next;
}

async function oneJob(jobId: string): Promise<void> {
  const t0 = Date.now();
  console.log(`[worker] job ${jobId} started (${running.size} running)`);
  // Timed and its Claude calls tagged as a step of its run (lib/runMetrics.ts): "job:<kind>:<mode>".
  const [meta] = await db.select({ runId: jobs.runId, kind: jobs.kind, payload: jobs.payload }).from(jobs).where(eq(jobs.id, jobId)).catch(() => []);
  const mode = typeof meta?.payload?.mode === 'string' ? `:${meta.payload.mode}` : '';
  const frameOnly = meta?.payload?.frameOnly === true ? ':frame_only' : '';
  try {
    await (meta ? withRunStep(meta.runId, `job:${meta.kind}${frameOnly || mode}`, () => runJob(jobId)) : runJob(jobId));
    console.log(`[worker] job ${jobId} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    // runJob has already marked it failed and refunded if nothing was billed.
    console.error(`[worker] job ${jobId} failed:`, err instanceof Error ? err.message : err);
  }
  // QC auto-fix (Settings › QC & auto-fix): regenerate what is still red. Never throws.
  const [job] = await db.select({ runId: jobs.runId, kind: jobs.kind }).from(jobs).where(eq(jobs.id, jobId)).catch(() => []);
  if (job?.kind === 'regenerate_segment' || job?.kind === 'render_export') await sweepAfter(job.runId);
}

async function oneRun(claimed: RunClaim): Promise<void> {
  const runId = claimed.id;
  const t0 = Date.now();
  console.log(`[worker] run ${runId} ${claimed.resume === 'start' ? 'started' : `resumed: ${claimed.resume}`} (${runningRuns.size} video(s), ${running.size} job(s) running)`);
  try {
    await withRunStep(runId, `run:${claimed.resume}`, () =>
      claimed.resume === 'start' ? executeRun(runId) : resumeRun(runId, { haltAfterImages: claimed.resume === 'frames' }),
    );
    console.log(`[worker] run ${runId} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    console.error(`[worker] run ${runId} failed:`, err instanceof Error ? err.message : err);
  }
  await sweepAfter(runId).catch(() => {});
}

async function tick(): Promise<boolean> {
  let started = 0;
  if (ROLE !== 'runs') {
    // Read each time: a change on the Settings page applies without a restart.
    const slots = atOnce('workerJobs');
    while (!stopping && running.size < slots) {
      const jobId = await claimJob();
      if (!jobId) break;
      const p = oneJob(jobId).finally(() => {
        running.delete(jobId);
        showBusy();
      });
      running.set(jobId, p);
      started++;
    }
  }

  if (ROLE !== 'jobs') {
    // Read each time, like the jobs: a change on the Settings page applies without a restart.
    const most = atOnce('workerRuns');
    while (!stopping && runningRuns.size < most) {
      const claimed = await claimRun();
      if (!claimed) break;
      const p = oneRun(claimed).finally(() => {
        runningRuns.delete(claimed.id);
        showBusy();
      });
      runningRuns.set(claimed.id, p);
      started++;
    }
  }

  if (started) showBusy();
  return started > 0;
}

async function loop() {
  console.log(`[worker] role=${ROLE}, up to ${atOnce('workerJobs')} job(s) and ${atOnce('workerRuns')} video(s) at once (Settings › Pacing), polling every ${POLL_MS}ms`);
  startHeartbeat(ROLE);
  // Work a dead worker left 'running' (crash, closed terminal): failed with Retry, never stuck.
  let lastReap = 0;
  while (!stopping) {
    if (Date.now() - lastReap > 60_000) {
      lastReap = Date.now();
      await reapStranded({ force: true })
        .then((r) => (r.runs || r.jobs || r.drafts) && console.log(`[worker] recovered stranded work: ${r.runs} run(s), ${r.jobs} job(s), ${r.drafts} draft(s)`))
        .catch((err) => console.error('[worker] recovery sweep failed:', err instanceof Error ? err.message : err));
      // A QC agent review whose process died (a restart mid-review): the run is swept again.
      await orphanedReviews()
        .then((ids) => ids.filter((id) => !sweeps.has(id)).forEach((id) => {
          console.log(`[worker] run ${id}: its QC agent review stopped with its process — reviewing again`);
          void sweepAfter(id);
        }))
        .catch((err) => console.error('[worker] review check failed:', err instanceof Error ? err.message : err));
    }
    let didWork = false;
    try {
      didWork = await tick();
    } catch (err) {
      console.error('[worker] claim failed:', err);
    }
    // Only sleep when idle — a busy queue drains back to back.
    if (!didWork) await new Promise((r) => setTimeout(r, POLL_MS));
  }
  // Stopping: let the jobs and videos already running finish (their vendor calls are paid for).
  if (running.size || runningRuns.size) console.log(`[worker] waiting for ${running.size} running job(s) and ${runningRuns.size} video(s)`);
  await Promise.allSettled([...running.values(), ...runningRuns.values()]);
  await Promise.allSettled([...sweeps.values()]);
}

function stop(why: string) {
  if (stopping) return;
  console.log(`\n[worker] ${why} — finishing current item, then exiting`);
  stopping = true;
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop(sig));
// Started by the desktop app (an IPC channel): it asks with a message, since
// Windows has no SIGTERM. A parent that is gone cannot stop us later, so stop too.
if (process.send) {
  process.on('message', (m) => m === 'shutdown' && stop('asked to stop'));
  process.on('disconnect', () => stop('the app closed'));
}

loop()
  .catch((err) => {
    console.error('[worker] fatal:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await stopHeartbeat();
    await pool.end();
    if (process.connected) process.disconnect();
  });
