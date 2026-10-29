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
 */
import { pool } from '../lib/db';
import { claimJob, claimRun } from '../lib/queue/claim';
import { executeRun, resumeRun } from '../lib/queue/orchestrator';
import { runJob } from '../lib/queue/editorOps';
import { autoFixAfterJob, autoFixRun } from '../lib/queue/autoFix';
import { setBusy, startHeartbeat, stopHeartbeat } from '../lib/queue/heartbeat';
import { reapStranded } from '../lib/queue/recover';

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 1000);
const ROLE = (process.env.WORKER_ROLE ?? 'all') as 'all' | 'jobs' | 'runs';
let stopping = false;

async function tick(): Promise<boolean> {
  if (ROLE !== 'runs') {
    const jobId = await claimJob();
    if (jobId) {
      const t0 = Date.now();
      setBusy(`job ${jobId}`, ROLE);
      console.log(`[worker] job ${jobId} started`);
      try {
        await runJob(jobId);
        console.log(`[worker] job ${jobId} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } catch (err) {
        // runJob has already marked it failed and refunded if nothing was billed.
        console.error(`[worker] job ${jobId} failed:`, err instanceof Error ? err.message : err);
      }
      // QC auto-fix (Settings › QC & auto-fix): regenerate what is still red. Never throws.
      await autoFixAfterJob(jobId);
      setBusy(null, ROLE);
      return true;
    }
  }

  if (ROLE !== 'jobs') {
    const claimed = await claimRun();
    if (claimed) {
      const runId = claimed.id;
      const t0 = Date.now();
      setBusy(`run ${runId}`, ROLE);
      console.log(`[worker] run ${runId} ${claimed.resume === 'start' ? 'started' : `resumed: ${claimed.resume}`}`);
      try {
        if (claimed.resume === 'start') await executeRun(runId);
        else await resumeRun(runId, { haltAfterImages: claimed.resume === 'frames' });
        console.log(`[worker] run ${runId} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } catch (err) {
        console.error(`[worker] run ${runId} failed:`, err instanceof Error ? err.message : err);
      }
      await autoFixRun(runId);
      setBusy(null, ROLE);
      return true;
    }
  }

  return false;
}

async function loop() {
  console.log(`[worker] role=${ROLE}, polling every ${POLL_MS}ms`);
  startHeartbeat(ROLE);
  // Work a dead worker left 'running' (crash, closed terminal): failed with Retry, never stuck.
  let lastReap = 0;
  while (!stopping) {
    if (Date.now() - lastReap > 60_000) {
      lastReap = Date.now();
      await reapStranded({ force: true })
        .then((r) => (r.runs || r.jobs || r.drafts) && console.log(`[worker] recovered stranded work: ${r.runs} run(s), ${r.jobs} job(s), ${r.drafts} draft(s)`))
        .catch((err) => console.error('[worker] recovery sweep failed:', err instanceof Error ? err.message : err));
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
