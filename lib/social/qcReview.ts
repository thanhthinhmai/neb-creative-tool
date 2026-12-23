import { eq } from 'drizzle-orm';
import { claudeModel } from '../anthropic';
import { db } from '../db';
import { runs, segments } from '../db/schema';
import { runFloOnPlan } from '../flo/plan';
import { autoFixStoppedByUser, saveRounds } from '../queue/qcRounds';
import type { AgentReview } from './clipQcTypes';
import { qcAgentKit } from './qcAgent';
import { reviewOwner } from './reviewLive';

/**
 * Autopilot's last look before export: the QC agent (lib/social/qcAgent.ts, on
 * the Claude plan) reviews every clip against the reference once and fixes what
 * a viewer would see — earlier takes first (it never cuts a clip), then at most
 * `gens` generations per shot. The auto-fix leaves the run alone meanwhile
 * (runs.qc_rounds.agentReview.state = working); when the agent finishes, every
 * shot is kept as it left it and the auto-fix sweeps again, which exports,
 * checks the export and delivers.
 *
 * Why: in the QC arena (2026-11-15, two products, blind per-shot scores) app
 * QC + this agent averaged 7.9, app QC alone 7.1, with fewer generations.
 *
 * The same agent also reviews the frames once, before the clips are paid for
 * (stage 'frame', runs.qc_rounds.agentFrameReview): a wrong frame makes every
 * clip from it wrong. It redraws only; the app approves the frames after it.
 * Its shots are not "kept": the auto-fix still fixes their clips.
 *
 * Runs detached in the process that swept (the worker): the worker keeps
 * making the agent's generations while it waits for them.
 */

export type ReviewStage = 'frame' | 'clip';
const FIELD = { frame: 'agentFrameReview', clip: 'agentReview' } as const;

export { REVIEW_STALE_MS, reviewBlocks } from './reviewLive';
const SESSIONS = 6;
const running = new Set<string>();

/**
 * The prompt of the next session after one stopped without finish (an outage, the step
 * limit, it ended its turn): the run is re-read from status, and the last session's own
 * notes come with it, so it does not start blind — the progress-notes handoff of
 * anthropic.com/engineering/effective-harnesses-for-long-running-agents. Its notes are
 * its words, not the run's state: status stays the truth.
 */
export function handoffPrompt(base: string, notes: string): string {
  const tail = notes.trim().slice(-2500);
  return tail ? `${base}\n\nYour notes from the last session (what you saw and planned then; check them against status, the run may have moved on):\n${tail}` : base;
}


/** Start the review (returns at once). `onDone` runs after it, whatever the outcome (the auto-fix sweeps again). */
export async function startAgentReview(runId: string, gens: number, onDone: (runId: string) => Promise<void>, stage: ReviewStage = 'clip'): Promise<void> {
  const key = `${runId}:${stage}`;
  if (running.has(key)) return;
  running.add(key);
  const startedAt = new Date().toISOString();
  await saveRounds(runId, { [FIELD[stage]]: { state: 'working', startedAt, ...reviewOwner() } });
  void review(runId, gens, startedAt, stage)
    .catch((err) => console.error(`[qc review] ${runId}:`, err instanceof Error ? err.message : err))
    .finally(() => {
      running.delete(key);
      void onDone(runId).catch((err) => console.error(`[qc review] ${runId}: sweep after the review failed:`, err instanceof Error ? err.message : err));
    });
}

async function review(runId: string, gens: number, startedAt: string, stage: ReviewStage): Promise<void> {
  const [run] = await db.select({ brandId: runs.brandId, name: runs.name }).from(runs).where(eq(runs.id, runId));
  if (!run) return;
  const kit = qcAgentKit(runId, { review: { gens, stage } });
  const what = stage === 'frame' ? 'frames' : 'clips';
  console.log(`[qc review] ${run.name}: the QC agent reviews the ${what} (${gens} generations per shot)`);
  let prompt = stage === 'frame' ? `Review the frames of run ${runId} before the clips are made. Start with status.` : `Review run ${runId} before it is exported. Start with status.`;
  let error: string | null = null;
  // Stop auto-fix (lib/queue/autoFix.ts stopAutoFix) marks the run in the database, from
  // whichever process: looked at every few seconds, it ends the agent's turn at once.
  const stop = new AbortController();
  const watch = setInterval(() => {
    void autoFixStoppedByUser(runId)
      .then((yes) => {
        if (yes) stop.abort();
      })
      .catch(() => {});
  }, 3000);
  watch.unref?.();
  for (let session = 1; session <= SESSIONS && !kit.finished() && !stop.signal.aborted; session++) {
    let notes = '';
    try {
      for await (const ev of runFloOnPlan({ ctx: { brandId: run.brandId, brandName: 'QC review', conversationId: `qc-review-${stage}-${runId}` }, system: kit.system, prompt, model: claudeModel(), kit, task: `qc-agent-${stage}`, signal: stop.signal })) {
        if (ev.type === 'activity') console.log(`[qc review] ${run.name}: ${ev.label}`);
        if (ev.type === 'text') notes += ev.delta;
      }
      error = null;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      if (stop.signal.aborted) break;
      console.error(`[qc review] ${run.name}: session ${session} failed: ${error}`);
      // No Claude at all: another session a minute later fails the same way; stop now.
      if (/not signed in|not logged in|no claude access/i.test(error)) break;
      await new Promise((r) => setTimeout(r, 60_000));
    }
    // A new session remembers nothing of the last one but the notes handed to it.
    prompt = handoffPrompt(`You were reviewing the ${what} of run ${runId} before ${stage === 'frame' ? 'the clips are made' : 'export'} and stopped before calling finish (a step limit or an error). Carry on from where the run is now: start with status.`, notes);
  }
  clearInterval(watch);
  if (stop.signal.aborted || (await autoFixStoppedByUser(runId).catch(() => false))) {
    // Stopped by the user: no shot is kept on its word (it did not finish); resuming reviews again.
    console.log(`[qc review] ${run.name}: ${what} — stopped by the user`);
    await saveRounds(runId, { [FIELD[stage]]: { state: 'failed', startedAt, finishedAt: new Date().toISOString(), note: 'stopped by you', gens: kit.gens(), shots: kit.verdicts(), byUser: true } });
    return;
  }
  const note = kit.finished();
  const result = {
    state: note ? ('done' as const) : ('failed' as const),
    startedAt,
    finishedAt: new Date().toISOString(),
    note: note ?? `the QC agent stopped without finishing${error ? ` (${error.slice(0, 200)})` : ''}`,
    gens: kit.gens(),
    shots: kit.verdicts(),
  };
  console.log(`[qc review] ${run.name}: ${what} — ${note ? `finished — ${note.slice(0, 300)}` : 'stopped without finishing'}`);
  if (stage === 'frame') {
    // The app approves the frames on its next sweep (lib/queue/autoFix.ts).
    await saveRounds(runId, { agentFrameReview: result });
    return;
  }
  // Every shot as the agent left it: the auto-fix does not redo what it judged.
  const segs = await db.select({ id: segments.id }).from(segments).where(eq(segments.runId, runId));
  const [row] = await db.select({ q: runs.qcRounds }).from(runs).where(eq(runs.id, runId));
  const keep = [...new Set([...(row?.q?.keep ?? []), ...segs.map((g) => g.id)])];
  await saveRounds(runId, {
    keep,
    agentReview: result,
  });
}
