import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { jobs, segments } from '../db/schema';
import { currentPriceSheet } from '../domain/priceSheet';
import { estimateFrameRedraw, estimateRegen } from '../domain/pricing';
import type { GenLength } from '../domain/types';
import { notifyEvent } from '../notify';
import { readAutoFixSettings, type AutoFixSettings } from '../settings/autoFix';
import { markSuggestionsTaken } from '../social/clipQc';
import type { AutoFixAttempt, AutoFixState, QcRounds } from '../social/clipQcTypes';
import { enqueueRegenerate } from './editorOps';
import { clipsKey, clipsRound, framesKey, framesRound, loadRun, saveRounds, speedKey, speedRound, type SpeedLimits } from './qcRounds';

/** The speed round's limits from Settings › QC & auto-fix. */
export const speedLimitsOf = (s: AutoFixSettings): SpeedLimits => ({
  min: s.speedMin,
  max: s.speedMax,
  motion: s.motion ? { min: s.motionMin, max: s.motionMax, skipStill: s.skipStillReference } : null,
});

/**
 * Auto-fix: the worker regenerates what the QC marks red, by itself, until it
 * passes — the user's process for a video: QC every frame and clip as it is
 * made, then all frames, all clips and the speed together; anything red is
 * made again (not trimmed) until QC says OK. Settings › QC & auto-fix turns
 * it on (off by default) and sets the limits.
 *
 * Runs after every run stage and every regeneration job (scripts/worker.ts).
 * One sweep:
 *   1. waits while any fix of the run is still queued or running;
 *   2. finds the red shots of the stage the run is at:
 *        frames  (awaiting_frame_review)  a severe frame QC, a failed frame,
 *                                         then the all-frames round
 *        clips   (ready)                  a severe clip QC, a failed or refused
 *                                         clip, then speed and the all-clips round
 *   3. for each: stops at the try limit; changes the approach once the same
 *      fault came back `sameFault` times (`refusals` for a refusal); stops
 *      before the run's auto-fix spend would pass the budget; else queues the
 *      fix (lib/queue/editorOps.ts enqueueRegenerate), recorded on its job as
 *      payload.autoFix — the shot's history the next sweep reads.
 * The rounds and the state (working / done / stopped) are kept in
 * runs.qc_rounds; a stop is sent as a notice (Settings › Notifications).
 *
 * Billing is unchanged: each fix is an ordinary regeneration, charged and
 * refunded like one; a started job is never resent to another account.
 */

type Seg = typeof segments.$inferSelect;
type Job = typeof jobs.$inferSelect;
type Stage = 'frame' | 'clip';

interface Fault {
  seg: Seg;
  stage: Stage;
  signal: string;
  reason: string;
  /** For a framing fault: which picture, and whether the product is too large. */
  frame?: 'start' | 'end';
  tooClose?: boolean;
  /** A frame that failed outright at the clip stage: redraw it with the clip. */
  needsFrame?: boolean;
}

const REFUSED = /prominent people|policy|violat|not allowed|refus/i;

const autoOf = (j: Job): AutoFixAttempt | null => (j.payload?.autoFix as AutoFixAttempt | undefined) ?? null;

/** Charged unless refunded (cancelled, or failed before reaching the vendor) — as lib/queue/shotCosts.ts counts it. */
const charged = (j: Job) => (j.status === 'cancelled' || (j.status === 'failed' && j.vendorCalls === 0) ? 0 : j.chargedCredits ?? 0);

function frameFaults(segs: Seg[]): Fault[] {
  const out: Fault[] = [];
  for (const seg of segs) {
    if (seg.state === 'needs_review' && (seg.qualityFlags ?? []).includes('frame_failed')) {
      out.push({ seg, stage: 'frame', signal: REFUSED.test(seg.error ?? '') ? 'refused' : 'failed', reason: seg.error ?? 'the frame failed' });
      continue;
    }
    const qc = seg.frameQc;
    if (qc?.verdict !== 'fail') continue;
    const severe = qc.issues.filter((i) => i.severity === 'severe');
    const first = severe[0];
    if (!first) continue;
    out.push({
      seg,
      stage: 'frame',
      signal: first.kind,
      reason: severe.map((i) => i.note).join('; '),
      frame: first.frame,
      tooClose: first.kind === 'framing' && first.direction === 'too_close',
    });
  }
  return out;
}

function clipFaults(segs: Seg[]): Fault[] {
  const out: Fault[] = [];
  for (const seg of segs) {
    if (seg.mediaSource === 'reference') continue; // the product photo itself: nothing to regenerate
    if (seg.state === 'needs_review') {
      const flags = seg.qualityFlags ?? [];
      const error = seg.error ?? '';
      out.push({
        seg,
        stage: 'clip',
        signal: REFUSED.test(error) ? 'refused' : 'failed',
        reason: error || 'the clip failed',
        needsFrame: flags.includes('frame_failed') || !seg.frameUrl,
      });
      continue;
    }
    const qc = seg.qc;
    if (!seg.videoUrl || qc?.verdict !== 'fail') continue;
    const severe = qc.issues.filter((i) => i.severity === 'severe');
    if (!severe.length) continue;
    out.push({ seg, stage: 'clip', signal: severe[0].kind, reason: severe.map((i) => i.note).join('; ') });
  }
  return out;
}

/** The approach for this try, or null when every approach was tried for this fault. */
function approachFor(fault: Fault, history: AutoFixAttempt[], s: AutoFixSettings): string | null {
  const same = history.filter((h) => h.signal === fault.signal);
  const limit = fault.signal === 'refused' ? s.refusals : s.sameFault;
  const used = new Set(same.map((h) => h.approach));
  const seg = fault.seg;
  if (fault.stage === 'frame') {
    const picture = seg.frameQc?.suggestion?.picture && !seg.frameQc.suggestion.appliedAt ? 'suggestion' : null;
    const ladder = [fault.tooClose ? 'zoom_out' : null, picture, 'same'].filter(Boolean) as string[];
    // Before the limit: the first fitting approach. At the limit: one not tried yet for this fault.
    if (same.length + 1 < limit) return ladder[0];
    return ladder.find((a) => a !== 'same' && !used.has(a)) ?? null;
  }
  if (fault.needsFrame) return same.length + 1 < limit || !used.has('redraw_frame') ? 'redraw_frame' : null;
  const motion = seg.qc?.suggestion?.motion && !seg.qc.suggestion.appliedAt ? 'suggestion' : null;
  if (same.length + 1 < limit) return motion ?? 'same';
  const ladder = [motion, seg.endFrameUrl ? 'drop_end_frame' : null, 'redraw_frame'].filter(Boolean) as string[];
  return ladder.find((a) => !used.has(a)) ?? null;
}

function costOf(fault: Fault, approach: string): number {
  const prices = currentPriceSheet();
  const seg = fault.seg;
  const kind = { copied: Boolean(seg.sceneUrl), needsEndFrame: seg.needsEndFrame && approach !== 'drop_end_frame' };
  if (fault.stage === 'frame') return estimateFrameRedraw(approach === 'zoom_out' ? false : seg.needsEndFrame, prices, Boolean(seg.sceneUrl));
  return estimateRegen(approach === 'redraw_frame' ? 'frame_and_video' : 'video_only', seg.genLength as GenLength, prices, kind);
}

async function queueFix(fault: Fault, approach: string, attempt: number): Promise<number> {
  const seg = fault.seg;
  const autoFix: AutoFixAttempt = { signal: fault.signal, attempt, approach, reason: fault.reason.slice(0, 500), stage: fault.stage };
  const note = `auto-fix try ${attempt}: ${approach} — ${fault.reason.slice(0, 200)}`;
  // A rewritten text only takes effect from the segment's own fields: a
  // "video only" regeneration ignores prompts sent with the job.
  if (approach === 'suggestion') {
    const sug = fault.stage === 'frame' ? seg.frameQc?.suggestion : seg.qc?.suggestion;
    await db
      .update(segments)
      .set({
        ...(fault.stage === 'frame' && sug?.picture ? { frameSubject: sug.picture } : {}),
        ...(fault.stage === 'frame' && sug?.endPicture ? { endFramePrompt: sug.endPicture } : {}),
        ...(fault.stage === 'clip' && sug?.motion ? { animationSubject: sug.motion } : {}),
      })
      .where(eq(segments.id, seg.id));
    await markSuggestionsTaken(seg.id).catch(() => {});
  }
  if (approach === 'drop_end_frame') {
    await db.update(segments).set({ endFrameUrl: null, needsEndFrame: false }).where(eq(segments.id, seg.id));
  }
  const res =
    fault.stage === 'frame'
      ? await enqueueRegenerate({
          segmentId: seg.id,
          mode: 'frame_and_video',
          frameOnly: true,
          ...(approach === 'zoom_out' ? { zoomOut: fault.frame ?? 'start' } : {}),
          note,
          autoFix,
        })
      : await enqueueRegenerate({ segmentId: seg.id, mode: approach === 'redraw_frame' ? 'frame_and_video' : 'video_only', note, autoFix });
  return res.credits;
}

async function setState(runId: string, prev: QcRounds | null, next: Omit<AutoFixState, 'at'>, runName: string): Promise<void> {
  const before = prev?.autoFix;
  await saveRounds(runId, { autoFix: { ...next, at: new Date().toISOString() } });
  const changed = before?.state !== next.state || (next.state === 'stopped' && before?.note !== next.note);
  if (!changed) return;
  if (next.state === 'stopped') {
    await notifyEvent({ at: Date.now(), account: `run:${runId}`, kind: 'qc-stopped', text: `“${runName}” auto-fix stopped: ${next.note ?? ''} /runs/${runId}` }).catch(() => {});
  } else if (next.state === 'done' && before?.state === 'working') {
    await notifyEvent({ at: Date.now(), account: `run:${runId}`, kind: 'qc-done', text: `“${runName}” auto-fix done: every frame and clip passed QC. /runs/${runId}` }).catch(() => {});
  }
}

/** What one sweep did — or, in a preview, would do — per red shot. */
export interface AutoFixPlan {
  shot: number;
  stage: Stage;
  signal: string;
  reason: string;
  /** The fix queued (or that would be), or null when the shot stopped. */
  approach: string | null;
  attempt: number;
  credits: number;
  stopped: string | null;
}

/** One sweep of a run (see the top of the file). Never throws. */
export async function autoFixRun(runId: string): Promise<void> {
  try {
    await sweep(runId, false);
  } catch (err) {
    console.error(`[auto-fix] run ${runId}:`, err instanceof Error ? err.message : err);
  }
}

/**
 * What a sweep would do now, without queueing or changing anything (the
 * rounds it needs are still run and kept). Works with the auto-fix off.
 */
export async function previewAutoFix(runId: string): Promise<{ stage: Stage | null; plan: AutoFixPlan[]; waiting: boolean }> {
  return sweep(runId, true);
}

/** After a regeneration job: sweep its run. */
export async function autoFixAfterJob(jobId: string): Promise<void> {
  const [job] = await db.select({ runId: jobs.runId, kind: jobs.kind }).from(jobs).where(eq(jobs.id, jobId));
  if (job?.kind === 'regenerate_segment') await autoFixRun(job.runId);
}

async function sweep(runId: string, dry: boolean): Promise<{ stage: Stage | null; plan: AutoFixPlan[]; waiting: boolean }> {
  const s = readAutoFixSettings();
  const none = { stage: null, plan: [], waiting: false };
  if (!s.enabled && !dry) return none;
  const { run, segs } = await loadRun(runId);
  if (!run) return none;
  const stage: Stage | null = run.status === 'awaiting_frame_review' ? 'frame' : run.status === 'ready' ? 'clip' : null;
  if (!stage || (stage === 'frame' && !s.frames) || (stage === 'clip' && !s.clips)) return { ...none, stage };

  const runJobs = await db.select().from(jobs).where(and(eq(jobs.runId, runId), eq(jobs.kind, 'regenerate_segment')));
  // One sweep at a time per run: the job that finishes last sweeps again.
  if (runJobs.some((j) => j.status === 'queued' || j.status === 'running') || segs.some((g) => ['queued', 'frame_working', 'video_working'].includes(g.state))) {
    return { stage, plan: [], waiting: true };
  }

  let rounds = run.qcRounds ?? null;
  let spent = runJobs.filter((j) => autoOf(j)).reduce((n, j) => n + charged(j), 0);

  let faults = stage === 'frame' ? frameFaults(segs) : clipFaults(segs);

  // The whole-run rounds, once every shot passes alone. Each runs again only
  // when what it looked at changed.
  if (!faults.length && s.rounds) {
    if (stage === 'frame') {
      if (rounds?.frames?.key !== framesKey(segs)) rounds = await saveRounds(runId, { frames: await framesRound(runId, segs) });
      for (const i of rounds.frames?.issues ?? []) {
        const seg = segs[i.shot - 1];
        if (seg && i.severity === 'severe') faults.push({ seg, stage, signal: 'round', reason: `all-frames round: ${i.note}` });
      }
    } else {
      const limits = speedLimitsOf(s);
      if (rounds?.speed?.key !== speedKey(segs, limits)) {
        rounds = await saveRounds(runId, { speed: await speedRound(runId, segs, run.videoProvider, limits) });
      }
      for (const r of rounds.speed?.shots ?? []) {
        const seg = segs[r.shot - 1];
        // Speed and motion count as separate faults: the same-fault limit is per kind.
        if (seg && r.verdict === 'fail') faults.push({ seg, stage, signal: /plays at/.test(r.reason ?? '') ? 'speed' : 'motion', reason: r.reason ?? `plays at ${r.speed}×` });
      }
      if (!faults.length) {
        if (rounds?.clips?.key !== clipsKey(segs)) rounds = await saveRounds(runId, { clips: await clipsRound(runId, segs) });
        for (const i of rounds.clips?.issues ?? []) {
          const seg = segs[i.shot - 1];
          if (seg && i.severity === 'severe') faults.push({ seg, stage, signal: 'round', reason: `all-clips round: ${i.note}` });
        }
      }
    }
    faults = faults.filter((f, i) => faults.findIndex((g) => g.seg.id === f.seg.id) === i);
  }

  // Shots the user keeps as they are (run page: Keep as is).
  const keep = new Set(rounds?.keep ?? []);
  faults = faults.filter((f) => !keep.has(f.seg.id));

  if (!faults.length) {
    if (!dry) await setState(runId, rounds, { state: 'done', note: null, spent: +spent.toFixed(2) }, run.name);
    return { stage, plan: [], waiting: false };
  }

  const stopped: string[] = [];
  const plan: AutoFixPlan[] = [];
  let queued = 0;
  for (const fault of faults) {
    const mine = runJobs.filter((j) => j.segmentId === fault.seg.id && j.status !== 'cancelled');
    const ofStage = mine.filter((j) => Boolean(j.payload?.frameOnly) === (fault.stage === 'frame'));
    const attempt = ofStage.length + 2; // the first generation was try 1
    const shot = `shot ${fault.seg.index + 1}`;
    const row: AutoFixPlan = { shot: fault.seg.index + 1, stage: fault.stage, signal: fault.signal, reason: fault.reason, approach: null, attempt, credits: 0, stopped: null };
    plan.push(row);
    const stop = (why: string) => {
      row.stopped = why;
      stopped.push(`${shot}: ${why}`);
    };
    if (attempt > s.maxTries) {
      stop(`${s.maxTries} tries used (${fault.reason.slice(0, 120)})`);
      continue;
    }
    const history = ofStage.map(autoOf).filter((a): a is AutoFixAttempt => Boolean(a));
    const approach = approachFor(fault, history, s);
    if (!approach) {
      stop(`the same fault keeps coming back and every approach was tried (${fault.reason.slice(0, 120)})`);
      continue;
    }
    const cost = costOf(fault, approach);
    row.approach = approach;
    row.credits = cost;
    if (s.budget > 0 && spent + cost > s.budget) {
      row.approach = null;
      stop(`the next fix (${cost} credits) would pass the auto-fix budget of ${s.budget} credits`);
      continue;
    }
    if (dry) {
      spent += cost;
      continue;
    }
    try {
      spent += await queueFix(fault, approach, attempt);
      queued++;
    } catch (err) {
      row.approach = null;
      stop(`could not queue the fix — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (dry) return { stage, plan, waiting: false };
  if (queued) await setState(runId, rounds, { state: 'working', note: stopped.length ? stopped.join(' · ') : null, spent: +spent.toFixed(2) }, run.name);
  else await setState(runId, rounds, { state: 'stopped', note: stopped.join(' · '), spent: +spent.toFixed(2) }, run.name);
  return { stage, plan, waiting: false };
}
