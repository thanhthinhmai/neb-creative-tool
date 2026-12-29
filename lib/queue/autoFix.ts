import { existsSync } from 'node:fs';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { MAYBE_CHARGED } from '../browser/flowStuck';
import { db } from '../db';
import { jobs, projects, runs, segments, socialProjects } from '../db/schema';
import { currentPriceSheet, type ModelChoices } from '../domain/priceSheet';
import { estimateFrameRedraw, estimateRegen } from '../domain/pricing';
import type { GenLength } from '../domain/types';
import { notifyEvent } from '../notify';
import { fallbackFor, readAutoFixSettings, type AutoFixSettings } from '../settings/autoFix';
import { bestWindows } from '../social/autoWindow';
import { GOES_TOO_FAR, measureClip, measureIssues } from '../social/clipMeasure';
import { appTransition, checkClip, clipStrips, exportReference, markSuggestionsTaken, qcFlags, recheckFrames, runReference, settledOf, shotReferenceFor, shotWindow } from '../social/clipQc';
import { endFrameGood, SECOND_LOOK_CLIP_KINDS, SECOND_LOOK_FRAME_KINDS, type AutoFixAttempt, type AutoFixState, type BestTake, type ClipQc, type FrameQc, type QcRounds, type SecondLook } from '../social/clipQcTypes';
import { repeatedClipProblem } from './shotCosts';
import { checkExport, plainCaptions } from '../social/exportQc';
import { rewriteFrameText, rewriteMotionText, type TriedMotion } from '../social/fixRewrite';
import { withoutWarp, type ClipPost } from '../social/templateTypes';
import { probeDuration } from '../render/ffmpeg';
import { localPath } from '../storage';
import { networkFailed } from '../netError';
import { reviewBlocks } from '../social/reviewLive';
import { getSetting } from '../settings/general';
import { cancelJob, editClip, enqueueExport, enqueueRegenerate, flowCreditsOf, recheckClip, restoreClip, restoreFrames } from './editorOps';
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
 * made again until QC says OK. Settings › QC & auto-fix turns it on (off by
 * default) and sets the limits.
 *
 * Runs after every run stage, every regeneration and every export job
 * (scripts/worker.ts). One sweep:
 *   1. waits while any fix of the run is still queued or running;
 *   2. finds the red shots of the stage the run is at:
 *        frames  (awaiting_frame_review)  a severe frame QC, a failed frame,
 *                                         then the all-frames round
 *        clips   (ready)                  a severe clip QC (picture check and
 *                                         measured motion, lib/social/clipMeasure.ts),
 *                                         a failed or refused clip, then speed
 *                                         and the all-clips round
 *      With `strict`, minor findings about motion, timing, camera, ending,
 *      hands and the person count as red too: those were what the user kept
 *      finding by eye after the QC had passed a run.
 *   3. free first (`freeFixes`): a red clip is searched for the stretch of the
 *      vendor's clip that follows the reference best (lib/social/autoWindow.ts);
 *      a stretch is used only when the full clip check passes it;
 *   4. else, for each: stops at the try limit; changes the approach once the
 *      same fault came back `sameFault` times (`refusals` for a refusal — and
 *      then switches the shot to `fallbackVideo`); stops before the run's
 *      auto-fix spend would pass the budget, or the Flow plan credits the
 *      auto-fix and the QC agent queued for the run would pass `flowCredits`
 *      (Flow is priced $0, so the budget never stops it); else queues the fix
 *      (lib/queue/editorOps.ts enqueueRegenerate), recorded on its job as
 *      payload.autoFix — the shot's history for the next sweep.
 *
 * Autopilot (`autopilot`) carries the run on with nobody watching: a shot that
 * stops keeps its best take (`bestTake`) and the run goes on; frames that all
 * pass are approved; clips that all pass are exported; the export is checked
 * (lib/social/exportQc.ts) and the notice says "delivered" with what is still
 * off. A shot the user changes by hand (clip edit, restore) is kept as is.
 *
 * Rounds and state live in runs.qc_rounds; a stop or a delivery is sent as a
 * notice (Settings › Notifications). Billing is unchanged: each fix is an
 * ordinary regeneration, charged and refunded like one.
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

/**
 * Minor findings that count as red in strict mode. Product shimmer and fabric
 * stay minor (Veo's shimmer inside a small patch is not a fault — calibrated
 * on the accepted Valenzuela run); "other" is reported only.
 *
 * A minor design_wrong ("the sleeve number looks like an 8, half hidden — worth a
 * look") is not red: in 5 eval-qc runs (2026-11-14 to 12-07) it made 3.6 of 23
 * accepted frames red for a redraw, and the one bad frame it caught was caught for
 * another fault than the user's. A severe design_wrong (garbled name, wrong
 * number, a patch on the wrong part) is red as before.
 */
const STRICT_CLIP_KINDS = new Set(['motion_mismatch', 'camera_mismatch', 'ending_wrong', 'frame_jump', 'extra_hands', 'hand_deformed', 'face_changed', 'object_appeared']);
const STRICT_FRAME_KINDS = new Set(['wrong_side', 'character_wrong', 'proportions', 'material_wrong']);

/** A job that failed before reaching the vendor: every account busy or resting (lib/queue/editorOps.ts runJob marks it). */
/**
 * A take that is not a try: it never reached the vendor, or the vendor refused it
 * before making anything and charged nothing — Flow's "We noticed some unusual
 * activity" (the account rests 5/10/30 min, lib/browser/flow.ts; the take waits
 * for it rather than eat one of the shot's tries).
 */
const notSentJob = (j: Job) => j.status === 'failed' && (j.payload?.notSent === true || j.vendorCalls === 0 || /unusual activity/i.test(j.error ?? ''));

/** Network failures on one shot before the auto-fix stops waiting for the network to come back. */
const NETWORK_STOP = 6;

/** How long to wait after "every account is busy … free again in 17 min": that time, else 5 minutes (at most 30). */
function busyWaitMs(error: string | null): number {
  const m = /in (\d+) ?(min|minutes?|s|sec|seconds?|h|hours?)\b/i.exec(error ?? '');
  const n = m ? Number(m[1]) : 5;
  const unit = m ? m[2].toLowerCase() : 'min';
  const ms = unit.startsWith('h') ? n * 3_600_000 : unit.startsWith('s') ? n * 1000 : n * 60_000;
  return Math.min(30 * 60_000, ms + 20_000);
}

/** One timer per run: sweep it again when an account should be free (this process only, e.g. the worker). */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
function sweepLater(runId: string, at: number): void {
  const old = timers.get(runId);
  if (old) clearTimeout(old);
  const t = setTimeout(() => {
    timers.delete(runId);
    void autoFixRun(runId);
  }, Math.max(5_000, at - Date.now()));
  t.unref?.();
  timers.set(runId, t);
}

const autoOf = (j: Job): AutoFixAttempt | null => (j.payload?.autoFix as AutoFixAttempt | undefined) ?? null;

/** Charged unless refunded (cancelled, or failed before reaching the vendor) — as lib/queue/shotCosts.ts counts it. */
const charged = (j: Job) => (j.status === 'cancelled' || (j.status === 'failed' && j.vendorCalls === 0) ? 0 : j.chargedCredits ?? 0);

/** A take the auto-fix or the QC agent queued (its notes start "QC agent:", lib/social/qcAgent.ts) — not one the user started. */
const byAutomation = (j: Job) => Boolean(autoOf(j)) || /^QC agent\b/.test(String(j.payload?.note ?? ''));

type RunModels = { imageProvider: string | null; videoProvider: string | null };

/**
 * The Flow plan credits a take used: the figure stored when it was queued
 * (payload.flowCredits), else — a job from before that — sized now from its
 * shot. None when it never reached Flow (cancelled, every account busy,
 * "unusual activity"): Flow takes nothing for those.
 */
function flowOfJob(j: Job, segs: Seg[], run: RunModels): number {
  if (j.status === 'cancelled' || notSentJob(j)) return 0;
  const stored = j.payload?.flowCredits;
  if (typeof stored === 'number') return stored;
  const seg = segs.find((g) => g.id === j.segmentId);
  if (!seg) return 0;
  const videoProvider = typeof j.payload?.videoProvider === 'string' ? j.payload.videoProvider : null;
  return flowCreditsOf(seg, run, { videoProvider, frameOnly: Boolean(j.payload?.frameOnly), mode: j.payload?.mode === 'video_only' ? 'video_only' : 'frame_and_video' });
}

/** Flow credits the auto-fix and the QC agent have queued for a run so far (Settings › QC & auto-fix › Flow credits per run). */
export async function runFlowCredits(runId: string): Promise<number> {
  const { run, segs } = await loadRun(runId);
  if (!run) return 0;
  const runJobs = await db.select().from(jobs).where(and(eq(jobs.runId, runId), eq(jobs.kind, 'regenerate_segment')));
  return runJobs.filter(byAutomation).reduce((n, j) => n + flowOfJob(j, segs, run), 0);
}

const flowCapNote = (next: number, cap: number) => `the next fix (~${next} Flow credits) would pass the run's limit of ${cap} Flow credits — approve or fix by hand`;

/**
 * Why a fix of `next` Flow credits may not be queued for this run, or null
 * when it may: it would pass Settings › QC & auto-fix › Flow credits per run.
 * The QC agent's generating tools ask this (lib/social/qcAgent.ts). A QC arena
 * run has its own per-shot limit, the same for every arm, and is left out.
 */
export async function flowCapProblem(runId: string, next: number): Promise<string | null> {
  const cap = readAutoFixSettings().flowCredits;
  if (!(cap > 0) || !(next > 0)) return null;
  const { run } = await loadRun(runId);
  if (!run || run.qcRounds?.arena) return null;
  const used = await runFlowCredits(runId);
  return used + next > cap ? `${flowCapNote(next, cap)} (${used} used so far)` : null;
}

/** The findings of a check that make it red: severe ones, and in strict mode the minor ones of the strict kinds. */
function redIssues<T extends { severity: string; kind: string }>(issues: T[], strict: boolean, kinds: Set<string>): T[] {
  const severe = issues.filter((i) => i.severity === 'severe');
  if (severe.length || !strict) return severe;
  return issues.filter((i) => kinds.has(i.kind));
}

/** A clip check's red findings; with holdDisputed, a disputed finding (clipMeasure.ts disputeIssues) waits for a look instead. */
const clipRed = (qc: ClipQc | null | undefined, strict: boolean, holdDisputed: boolean) =>
  qc ? redIssues(holdDisputed ? qc.issues.filter((i) => !i.disputed) : qc.issues, strict, STRICT_CLIP_KINDS) : [];
const frameRed = (qc: FrameQc | null | undefined, strict: boolean) => (qc ? redIssues(qc.issues, strict, STRICT_FRAME_KINDS) : []);
/** A shot's red frame findings. A start/end mismatch no longer matters once the end frame is not sent to the video model. */
const frameRedOf = (seg: Pick<Seg, 'frameQc' | 'endFrameToVideo'>, strict: boolean) =>
  frameRed(seg.frameQc, strict).filter((i) => i.kind !== 'pair_mismatch' || seg.endFrameToVideo);

function frameFaults(segs: Seg[], strict: boolean): Fault[] {
  const out: Fault[] = [];
  for (const seg of segs) {
    // Any shot left needing review at the frame stage is a fault: the first draw failed
    // ('frame_failed'), or a redraw did ('generation_failed' — the image model handed the
    // reference frame back unchanged, 2026-11-21). Only the first was counted before, so a
    // failed redraw was neither red nor unchecked and the sweep said "every frame passed".
    if (seg.state === 'needs_review') {
      out.push({ seg, stage: 'frame', signal: REFUSED.test(seg.error ?? '') ? 'refused' : 'failed', reason: seg.error ?? 'the frame failed' });
      continue;
    }
    const red = frameRedOf(seg, strict);
    const first = red[0];
    if (!first) continue;
    out.push({
      seg,
      stage: 'frame',
      signal: first.kind,
      reason: red.map((i) => i.note).join('; '),
      frame: first.frame,
      tooClose: first.kind === 'framing' && first.direction === 'too_close',
    });
  }
  return out;
}

/** How many drawings of the shot (the current one included) carry this red frame finding. */
function frameRepeats(seg: Seg, kind: string, strict: boolean): number {
  return [seg.frameQc, ...(seg.frameHistory ?? []).map((h) => h.frameQc)].filter((q) => q && frameRed(q, strict).some((i) => i.kind === kind)).length;
}

/** Signals that are not a check's finding: a failed or refused take, no check, the whole-run rounds, the measured speed. */
const NOT_A_FINDING = new Set(['failed', 'refused', 'unchecked', 'round', 'speed', 'motion']);
const LOOK_CLIP = new Set(SECOND_LOOK_CLIP_KINDS);
const LOOK_FRAME = new Set(SECOND_LOOK_FRAME_KINDS);

/** The take's red findings, when every one is of a kind the check often gets wrong and it has not had its second look. */
function secondLookOf(fault: Fault, s: AutoFixSettings): { kind: string; note: string }[] | null {
  if (NOT_A_FINDING.has(fault.signal)) return null;
  const seg = fault.seg;
  const qc = fault.stage === 'clip' ? seg.qc : seg.frameQc;
  if (!qc || qc.error || qc.secondLook) return null;
  const red = fault.stage === 'clip' ? clipRed(seg.qc, s.strict, s.holdDisputed) : frameRedOf(seg, s.strict);
  const look = fault.stage === 'clip' ? LOOK_CLIP : LOOK_FRAME;
  return red.length && red.every((i) => look.has(i.kind)) ? red : null;
}

/**
 * Check the take once more (Settings › secondLook). The second check is saved and stands:
 * a finding it does not make again is not fixed. Never throws; a look that cannot run
 * marks the first check as looked at, so the fix goes ahead as before.
 */
async function takeSecondLook(fault: Fault, red: { kind: string; note: string }[], s: AutoFixSettings): Promise<void> {
  const seg = fault.seg;
  const clip = fault.stage === 'clip';
  const first = red.map((i) => `${i.kind}: ${i.note}`.slice(0, 300));
  const mark = (agreed: boolean): SecondLook => ({ at: new Date().toISOString(), first, agreed });
  try {
    if (clip) await recheckClip(seg.id);
    else await recheckFrames(seg.id);
    const [fresh] = await db.select().from(segments).where(eq(segments.id, seg.id));
    if (!fresh) return;
    const agreed = clip ? clipRed(fresh.qc, s.strict, s.holdDisputed).length > 0 : frameRedOf(fresh, s.strict).length > 0;
    if (clip && fresh.qc) await db.update(segments).set({ qc: { ...fresh.qc, secondLook: mark(agreed) } }).where(eq(segments.id, seg.id));
    if (!clip && fresh.frameQc) await db.update(segments).set({ frameQc: { ...fresh.frameQc, secondLook: mark(agreed) } }).where(eq(segments.id, seg.id));
    console.log(`[auto-fix] shot ${seg.index + 1}: second look at the ${clip ? 'clip' : 'frames'} — ${agreed ? 'still red, fixing' : 'passed this time, not fixed'} (first: ${first.join('; ').slice(0, 160)})`);
  } catch (err) {
    console.error(`[auto-fix] shot ${seg.index + 1}: second look failed:`, err instanceof Error ? err.message : err);
    if (clip && seg.qc) await db.update(segments).set({ qc: { ...seg.qc, secondLook: mark(true) } }).where(eq(segments.id, seg.id)).catch(() => {});
    if (!clip && seg.frameQc) await db.update(segments).set({ frameQc: { ...seg.frameQc, secondLook: mark(true) } }).where(eq(segments.id, seg.id)).catch(() => {});
  }
}

function clipFaults(segs: Seg[], strict: boolean, holdDisputed: boolean): Fault[] {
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
    if (!seg.videoUrl) continue;
    const red = clipRed(seg.qc, strict, holdDisputed);
    if (!red.length) continue;
    out.push({ seg, stage: 'clip', signal: red[0].kind, reason: red.map((i) => i.note).join('; ') });
  }
  return out;
}

/** Faults fixed on the run's own video model even with fallbackOnFault (approachFor). */
const ON_MAIN_MODEL = new Set(['speed', 'motion', 'unchecked', 'camera_mismatch', 'timing_mismatch', 'motion_mismatch']);

/** The approach for this try, or null when every approach was tried for this fault. */
export function approachFor(fault: Fault, history: AutoFixAttempt[], s: AutoFixSettings, provider: string | null, fallbackDead = false): string | null {
  const same = history.filter((h) => h.signal === fault.signal);
  const limit = fault.signal === 'refused' ? s.refusals : s.sameFault;
  const used = new Set(same.map((h) => h.approach));
  const seg = fault.seg;
  // The clip may be made and charged already (lib/browser/flowStuck.ts): a person looks first.
  if (fault.signal === 'failed' && MAYBE_CHARGED.test(fault.reason)) return null;
  const rewrites = same.filter((h) => h.approach === 'rewrite' || h.approach === 'rewrite_frame' || h.approach === 'rewrite_motion').length;
  // Only an end frame the video model gets can be dropped; the drawn frame stays for checking.
  const canDrop = Boolean(seg.endFrameUrl && seg.endFrameToVideo);
  if (fault.stage === 'frame') {
    // Start and end are not one shot (the clip would jump-cut to the end): drawn again once, the
    // end from the start (replica.ts endFromStart); still apart, the clip is made from the start alone.
    if (fault.signal === 'pair_mismatch') {
      // The words the check wrote for the end first: drawn from the same words it came back unlit both times (2026-12-25).
      const sug = seg.frameQc?.suggestion;
      if ((sug?.endPicture || sug?.picture) && !sug.appliedAt && !used.has('suggestion')) return 'suggestion';
      if (!same.length) return 'same';
      if (same.length < 2 && !used.has('rewrite')) return 'rewrite';
      return canDrop && !used.has('drop_end_frame') ? 'drop_end_frame' : null;
    }
    // Zoom out needs the reference frame and the drawn one (editorOps); a shot drawn from words
    // alone has neither, and its failed job is never recorded — it looped every 5 minutes on the
    // Navy batch (2e44536b shot 4, 2026-11-22) until redrawn from the check's own rewrite.
    const zoomable = Boolean(seg.sceneUrl && (fault.frame === 'end' ? seg.endFrameUrl : seg.frameUrl));
    if (fault.tooClose && zoomable && !used.has('zoom_out')) return 'zoom_out';
    const picture = (seg.frameQc?.suggestion?.picture || seg.frameQc?.suggestion?.endPicture || seg.frameQc?.suggestion?.motion) && !seg.frameQc.suggestion.appliedAt ? 'suggestion' : null;
    // First try: the check's own rewrite, else the same words (a one-off glitch often goes away).
    if (!same.length) return picture ?? 'same';
    // The same fault came back: new words written from the findings, each time from the latest
    // (QC arena 2026-11-14: the same words 0 of 4, a rewrite 2 of 2 on the sleeveless shot).
    if (picture && !used.has('suggestion')) return 'suggestion';
    return rewrites < limit ? 'rewrite' : null;
  }
  // Refused again and again (Flow "prominent people" on a real team's jersey worn by a
  // person — 5 refusals on the Rays clone, Grok made it first try): another video model.
  const fallback = s.fallbackVideo.trim();
  // A fallback whose accounts are all spent (Grok's limit, its key out of credits) would
  // only waste the try (Rays shot 6, QC arena 2026-11-15): left out until it works again.
  if (fault.signal === 'refused' && fallback && !fallbackDead && provider !== fallback && same.length + 1 >= limit) return 'switch_provider';
  // The owner's choice (fallbackOnFault): a wrong clip is remade with the fallback model at
  // once (e.g. Grok first, Flow for the shots it got wrong); later tries stay on it (providerOf).
  // Not for a measured pace or motion fault (or a check that could not run): new motion words on
  // the run's own model fix those, and the fallback spent the run's Flow credits on them (test 7,
  // 2026-12-19: four of six fallback clips were for speed or motion and hit the 60-credit limit).
  if (s.fallbackOnFault && fallback && !fallbackDead && provider !== fallback && !ON_MAIN_MODEL.has(fault.signal) && !fault.needsFrame && !frameRedOf(seg, s.strict).length) return 'switch_provider';
  // Refused ("prominent people"): the same words would be refused again. New words first,
  // without names, teams or lettering (the jersey in the frame stays as drawn).
  if (fault.signal === 'refused' && !used.has('rewrite_motion')) return 'rewrite_motion';
  if (fault.needsFrame) return same.length + 1 < limit || !used.has('redraw_frame') ? 'redraw_frame' : null;
  // The frame itself is still red (kept as a best take): every clip made from it inherits the
  // fault (the arena's shot 2: clip after clip "product changed" from a sleeveless frame).
  // Redraw it, with new words, before another clip.
  if (frameRedOf(seg, s.strict).length && !used.has('rewrite_frame')) return 'rewrite_frame';
  // A picture jump inside the shot is almost always the video model hard-cutting to a separately
  // drawn end frame (Texas Longhorns, 2026-12-02/03): the end frame goes first, before new words.
  if (fault.signal === 'frame_jump' && canDrop && !used.has('drop_end_frame')) return 'drop_end_frame';
  // The push is made by the edit and the model already told to hold still (replica.ts edit-zoom): camera
  // words never reach it, so a rewrite would pay for the same prompt again. One more take, then the best one.
  const pushedAnyway = seg.post?.cameraPlan === 'edit-zoom' && fault.signal === 'camera_mismatch' && fault.reason.split('; ').every((r) => r.endsWith(GOES_TOO_FAR));
  if (pushedAnyway) return history.some((h) => h.approach === 'same') ? null : 'same';
  const motion = seg.qc?.suggestion?.motion && !seg.qc.suggestion.appliedAt ? 'suggestion' : null;
  // The same words once at most per shot: the fault's name changes from take to take
  // (drift, then a jump, then a wrong number), and counting per name gave the Rays
  // shot 1 four blind retakes out of ten (QC arena 2026-11-15). After one, new motion
  // words from the latest findings, as the agent and Claude arms did.
  const blind = history.filter((h) => h.approach === 'same').length;
  const rewritesAll = history.filter((h) => h.approach === 'rewrite_motion').length;
  const fresh = blind < 1 ? 'same' : rewritesAll < 3 ? 'rewrite_motion' : 'same';
  // A clip that moves too much or at the wrong moments needs other motion words, not the same ones again.
  const pace = fault.signal === 'camera_mismatch' || fault.signal === 'timing_mismatch' || fault.signal === 'motion_mismatch';
  if (!same.length) return motion ?? (pace && rewritesAll < 3 ? 'rewrite_motion' : fresh);
  // The product came out wrong twice: words do not teach the model a part it has not seen (another building in
  // four clips running, 48 Flow credits, 2026-12-25). Show it the end frame, then other frames; then the best take stays.
  if (fault.signal === 'product_changed') {
    if (seg.endFrameUrl && !seg.endFrameToVideo && endFrameGood(seg.frameQc) && !used.has('send_end_frame')) return 'send_end_frame';
    if (same.length >= 2) return used.has('redraw_frame') ? null : 'redraw_frame';
  }
  if (motion && !used.has('suggestion')) return 'suggestion';
  if (same.length + 1 < limit) return rewrites < 2 ? 'rewrite_motion' : fresh;
  const ladder = [rewrites < 2 ? 'rewrite_motion' : null, canDrop ? 'drop_end_frame' : null, 'redraw_frame'].filter(Boolean) as string[];
  return ladder.find((a) => !used.has(a)) ?? null;
}

function costOf(fault: Fault, approach: string, models: ModelChoices): number {
  const prices = currentPriceSheet(models);
  const seg = fault.seg;
  const kind = { copied: Boolean(seg.sceneUrl), needsEndFrame: seg.needsEndFrame && approach !== 'drop_end_frame' };
  if (fault.stage === 'frame') return estimateFrameRedraw(approach === 'zoom_out' ? false : seg.needsEndFrame, prices, Boolean(seg.sceneUrl));
  return estimateRegen(approach === 'redraw_frame' || approach === 'rewrite_frame' ? 'frame_and_video' : 'video_only', seg.genLength as GenLength, prices, kind);
}

/** The Flow credits this fix would take, made as queueFix makes it. */
function flowCostOf(fault: Fault, approach: string, run: RunModels, provider: string | null, fallback: string): number {
  const seg = fault.seg;
  if (fault.stage === 'frame') return flowCreditsOf({ ...seg, needsEndFrame: approach === 'zoom_out' ? false : seg.needsEndFrame }, run, { frameOnly: true, mode: 'frame_and_video' });
  const videoProvider = approach === 'switch_provider' ? fallback : provider;
  const mode = approach === 'redraw_frame' || approach === 'rewrite_frame' ? 'frame_and_video' : 'video_only';
  return flowCreditsOf({ ...seg, needsEndFrame: seg.needsEndFrame && approach !== 'drop_end_frame' }, run, { videoProvider, mode });
}

/** The video model this shot's takes are made with: the last one the auto-fix switched it to, else the run's. */
function providerOf(segJobs: Job[], runProvider: string | null): string | null {
  // A switch whose model could not take the job (its key out of credits) is not followed: back
  // to the run's model. Test 5, 2026-12-18: four shots switched to a Grok key with no credits,
  // then stayed on it for every try after (12 jobs, none made).
  const last = [...segJobs]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .find((j) => typeof j.payload?.videoProvider === 'string' && !(j.status === 'failed' && SPENT.test(j.error ?? '')));
  return (last?.payload.videoProvider as string | undefined) ?? runProvider;
}

/** Account errors: the fallback model cannot take a job now (limit reached, key out of credits, no account). */
const SPENT = /No eligible|limit reached|Usage limit|out of credits|not enough credits|spending-limit|40[13]|503|account is resting|can be used|no longer offered|DEPRECATED_MODEL/i;

/** Did the fallback model's last job, in any run in the last 6 hours, fail on its accounts? */
async function fallbackSpent(fallback: string): Promise<boolean> {
  if (!fallback) return false;
  const recent = await db
    .select({ status: jobs.status, error: jobs.error, payload: jobs.payload, at: jobs.createdAt })
    .from(jobs)
    .where(and(eq(jobs.kind, 'regenerate_segment'), gt(jobs.createdAt, new Date(Date.now() - 6 * 3_600_000))));
  const last = recent.filter((j) => j.payload?.videoProvider === fallback && (j.status === 'done' || j.status === 'failed')).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  return Boolean(last && last.status === 'failed' && SPENT.test(last.error ?? ''));
}

/** The owner's product facts for a run's checks and rewrites. */
async function factsOf(runId: string): Promise<string | null> {
  const [p] = await db.select({ facts: socialProjects.productFacts }).from(socialProjects).where(eq(socialProjects.runId, runId));
  return p?.facts?.trim() || null;
}

/**
 * New words for the frame(s) the check marked wrong, from its findings
 * (lib/social/fixRewrite.ts): the start frame's picture and/or the end
 * frame's, each only when its own frame has findings.
 */
async function rewriteFrames(seg: Seg): Promise<void> {
  const issues = (seg.frameQc?.issues ?? []).filter((i) => i.severity === 'severe' || STRICT_FRAME_KINDS.has(i.kind));
  if (!issues.length) return;
  const facts = await factsOf(seg.runId);
  const patch: Partial<Seg> = {};
  const start = issues.filter((i) => i.frame !== 'end').map((i) => i.note);
  const end = issues.filter((i) => i.frame === 'end').map((i) => i.note);
  const picture = seg.frameSubject || seg.framePrompt;
  if (start.length && picture) {
    const r = await rewriteFrameText({ text: picture, findings: start, facts, referenceUrl: seg.sceneUrl, drawnUrl: seg.frameUrl, photos: seg.refUrls ?? [] });
    patch.frameSubject = r.text;
    console.log(`[auto-fix] shot ${seg.index + 1}: picture rewritten — ${r.changed}`);
  }
  if (end.length && seg.needsEndFrame) {
    const r = await rewriteFrameText({ text: seg.endFramePrompt || picture, findings: end, facts, referenceUrl: seg.sceneEndUrl, drawnUrl: seg.endFrameUrl, photos: seg.refUrls ?? [] });
    patch.endFramePrompt = r.text;
    console.log(`[auto-fix] shot ${seg.index + 1}: end picture rewritten — ${r.changed}`);
  }
  if (Object.keys(patch).length) await db.update(segments).set(patch).where(eq(segments.id, seg.id));
}

/** New motion words from the clip check's findings and its measured numbers. */
async function rewriteMotion(seg: Seg, refusal?: string): Promise<void> {
  const text = seg.animationSubject || seg.animationPrompt;
  if (refusal && text) {
    const r = await rewriteMotionText({
      text,
      findings: [
        `The video model refused these words before making anything: "${refusal.slice(0, 200)}". Describe the same motion without any person's, player's or team's name, without quoting the lettering or numbers on the garment, and without words that suggest a famous or real person.`,
      ],
    });
    await db.update(segments).set({ animationSubject: r.text }).where(eq(segments.id, seg.id));
    console.log(`[auto-fix] shot ${seg.index + 1}: motion rewritten after a refusal — ${r.changed}`);
    return;
  }
  const issues = (seg.qc?.issues ?? []).filter((i) => i.severity === 'severe' || STRICT_CLIP_KINDS.has(i.kind));
  if (!issues.length || !text) return;
  const m = seg.qc?.measure;
  const measured = m ? `motion amount ×${m.amount ?? '?'} of the reference, timing off ${m.timingS ?? '?'} s, drift ${m.drift ?? '?'}, ${m.jumps.length} jumps${m.tailRef != null ? `, still moving at the end: ours ${m.tailOurs} vs reference ${m.tailRef}` : ''}` : null;
  // The vendor's clip plays faster to fit the shot: whatever moves in it moves that much faster on screen.
  const raw = seg.rawVideoUrl ? localPath(seg.rawVideoUrl) : null;
  const rawS = raw && !seg.post?.fromS && !seg.post?.toS ? await probeDuration(raw).catch(() => 0) : 0;
  const speedup = rawS / Math.max(0.1, seg.endS - seg.startS);
  const pace = speedup > 1.3 ? `the ${rawS.toFixed(0)} s clip is played ${speedup.toFixed(1)}× faster to fill this ${(seg.endS - seg.startS).toFixed(1)} s shot, so every movement must be asked for that much slower and smaller` : null;
  // What the check saw, not only its words: the frame rewrite looks at the pictures and fixed
  // the sleeveless shot first time; the motion rewrite read words only. And the texts that
  // already failed on this shot, so a rewrite changes approach instead of rewording.
  // The shot's own stretch of the reference (a clone that skipped shots is on its own timeline).
  const ref = await shotReferenceFor(seg).catch(() => null);
  const pictures = seg.videoUrl ? await clipStrips({ clipUrl: seg.videoUrl, referenceUrl: ref?.url ?? null, startS: ref?.startS ?? seg.startS, seconds: seg.endS - seg.startS }).catch(() => []) : [];
  const tried: TriedMotion[] = (seg.videoHistory ?? [])
    .filter((v) => v.motion)
    .map((v) => {
      const bad = (v.qc?.issues ?? []).filter((i) => i.severity === 'severe').map((i) => i.note);
      return { text: v.motion!, outcome: bad.length ? bad.join('; ').slice(0, 300) : `${v.qc?.verdict ?? 'not checked'}` };
    });
  const r = await rewriteMotionText({ text, findings: issues.map((i) => i.note), measured: [measured, pace, seg.post?.cameraPlan === 'edit-zoom' ? "the camera is locked in this clip and its push is added in the edit: only what moves in the scene can be changed by words" : null].filter(Boolean).join('; ') || null, pictures, tried, startFrameUrl: seg.frameUrl, must: (seg.must ?? []).filter((x) => x.kind === 'motion' || x.kind === 'ending').map((x) => x.text) });
  await db.update(segments).set({ animationSubject: r.text }).where(eq(segments.id, seg.id));
  console.log(`[auto-fix] shot ${seg.index + 1}: motion rewritten — ${r.changed}`);
}

async function queueFix(fault: Fault, approach: string, attempt: number, provider: string | null, fallback: string): Promise<number> {
  const seg = fault.seg;
  const autoFix: AutoFixAttempt = { signal: fault.signal, attempt, approach, reason: fault.reason.slice(0, 500), stage: fault.stage };
  const note = `auto-fix try ${attempt}: ${approach} — ${fault.reason.slice(0, 200)}`;
  // The frame check's new motion words go in with every frame fix: a frame redrawn with the right
  // patch kept a motion that stroked the old one, and the clips grew the old one's lettering
  // (49ers unboxing shot 3, 2026-12-23).
  const frameMotion = fault.stage === 'frame' && !seg.frameQc?.suggestion?.appliedAt ? seg.frameQc?.suggestion?.motion?.trim() : null;
  if (frameMotion) await db.update(segments).set({ animationSubject: frameMotion }).where(eq(segments.id, seg.id));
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
    // The clip is made from the start frame only; the end frame stays drawn so the shot can still be checked against it.
    await db.update(segments).set({ endFrameToVideo: false }).where(eq(segments.id, seg.id));
  }
  if (approach === 'send_end_frame') await db.update(segments).set({ endFrameToVideo: true }).where(eq(segments.id, seg.id));
  if (approach === 'rewrite' || approach === 'rewrite_frame') await rewriteFrames(seg).catch((err) => console.error(`[auto-fix] shot ${seg.index + 1}: rewrite failed, redrawing as is:`, err instanceof Error ? err.message : err));
  if (approach === 'rewrite_motion') await rewriteMotion(seg, fault.signal === 'refused' ? fault.reason : undefined).catch((err) => console.error(`[auto-fix] shot ${seg.index + 1}: motion rewrite failed, regenerating as is:`, err instanceof Error ? err.message : err));
  const videoProvider = approach === 'switch_provider' ? fallback : provider;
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
      : await enqueueRegenerate({
          segmentId: seg.id,
          mode: approach === 'redraw_frame' || approach === 'rewrite_frame' ? 'frame_and_video' : 'video_only',
          note,
          autoFix,
          ...(videoProvider ? { videoProvider } : {}),
        });
  return res.credits;
}

/**
 * The free fix: the best stretches of this shot's vendor clip, each cut and
 * given the full clip check; the first that is not red becomes the clip.
 * Searched once per vendor clip. Returns the stretch used, or null.
 */
async function tryWindow(seg: Seg, reference: { url: string; startS: number }, s: AutoFixSettings): Promise<string | null> {
  const referenceUrl = reference.url;
  // A fault in the picture (a wrong number drawn late in the clip, a hand flying out)
  // is not in the motion numbers: the stretch in use can move best and still be wrong.
  // Then stretches that move about as well are tried too, and the picture check decides
  // (Rays shot 1: the clip drew "25" from 1.75 s on; Claude used 3.4–4.3 s, free).
  const red = clipRed(seg.qc, s.strict, s.holdDisputed);
  const picture = red.some((i) => !MEASURED_KINDS.has(i.kind) || i.kind === 'frame_jump');
  const picks = await bestWindows(seg, referenceUrl, { speedMin: s.speedMin, speedMax: s.speedMax, warp: s.warp }, picture ? 5 : 3, reference.startS);
  const cur = { fromS: seg.post?.fromS ?? 0, toS: seg.post?.toS ?? null };
  for (const p of picks) {
    if (p.issues.some((i) => i.severity === 'severe' && i.kind !== 'other')) break;
    if (picture) {
      // About as good in motion, and other frames than the ones in use.
      if (p.score > p.currentScore + 1.5) break;
      if (Math.abs(p.fromS - cur.fromS) < 0.3 && (cur.toS == null || Math.abs(p.toS - cur.toS) < 0.3)) continue;
    } else if (p.score >= p.currentScore - 0.3) break; // clearly better motion only
    // A re-timed pick carries its knots; a stretch at one speed drops any earlier re-timing.
    const post: ClipPost = { ...withoutWarp(seg.post ?? {}), fromS: p.fromS, toS: p.toS, ...(p.warp ? { warp: p.warp } : {}) };
    const { videoUrl } = await editClip(seg.id, post, false);
    // Measured on the cut clip first, free: the search judged a model of it (no drift, and a
    // re-timing's skipped frames add up a little high); a measured fault here skips the picture check.
    if (await measuredRed(videoUrl, seg, reference)) continue;
    // The picture check too: the stretch that moves best was once the one where Veo
    // had redrawn the back as "PLAYER NAME 25" (Rays shot 4).
    const qc = await checkClip({
      shot: { runId: seg.runId, index: seg.index },
      clipUrl: videoUrl,
      startS: seg.startS,
      endS: seg.endS,
      frameUrl: seg.frameUrl!,
      endFrameUrl: seg.endFrameUrl,
      photos: seg.refUrls ?? [],
      motion: seg.animationSubject || seg.animationPrompt,
      cameraFixed: Boolean(seg.cameraFixed),
      post,
      person: seg.shotType === 'character',
      referenceUrl,
      referenceStartS: reference.startS,
    });
    if (qc.error || clipRed(qc, s.strict, s.holdDisputed).length) continue;
    const applied = await editClip(seg.id, post, true);
    await db.update(segments).set({ qc, qualityFlags: qcFlags(qc), updatedAt: new Date() }).where(eq(segments.id, seg.id));
    console.log(`[auto-fix] shot ${seg.index + 1}: free fix, seconds ${p.fromS}–${p.toS} of the vendor clip (${p.speed}×${p.warp ? `, re-timed over ${p.warp.length} knots` : ''}) → ${applied.videoUrl}`);
    return `${p.fromS}-${p.toS}${p.warp ? ' re-timed' : ''}`;
  }
  return null;
}

/** A cut clip with a severe measured fault against its reference stretch (no AI). False when it cannot be measured. */
async function measuredRed(videoUrl: string, seg: Seg, reference: { url: string; startS: number }): Promise<boolean> {
  const file = localPath(videoUrl);
  const refFile = localPath(reference.url);
  if (!file || !refFile) return false;
  const m = await measureClip(file, seg.endS - seg.startS, { file: refFile, startS: reference.startS }, { person: seg.shotType === 'character', transition: appTransition(seg.post), plannedStill: Boolean(seg.cameraFixed), settledS: await settledOf(seg.runId, reference.startS, seg.endS - seg.startS).catch(() => null) }).catch(() => null);
  return Boolean(m && measureIssues(m).some((i) => i.severity === 'severe' && i.kind !== 'other'));
}

/** Kinds the motion numbers (lib/social/clipMeasure.ts) can find; the rest only the picture check sees. */
const MEASURED_KINDS = new Set(['timing_mismatch', 'camera_mismatch', 'motion_mismatch', 'frame_jump']);

/** A take's faults as one number: lower is better. Unchecked takes rank last. */
function takeScore(issues: { severity: string; kind: string }[] | null, strictKinds: Set<string>): number {
  if (!issues) return 1000;
  return issues.reduce((n, i) => n + (i.severity === 'severe' ? 10 : strictKinds.has(i.kind) ? 3 : 1), 0);
}

/**
 * A clip take's score: its faults, plus how far its amount of motion is from the reference's
 * (6 per doubling beyond "follows closely", 0.7–1.45×). Without it three takes at 6×, 7× and
 * 9.6× all counted as "one severe fault" and the shot kept the 9.6× one (b7489480 shot 4).
 */
function clipScore(qc: ClipQc | null | undefined): number {
  const faults = takeScore(qc?.issues ?? null, STRICT_CLIP_KINDS);
  const m = qc?.measure;
  if (!m || m.stillReference || !m.amount || m.amount <= 0) return faults;
  const over = m.amount > 1.45 ? Math.log2(m.amount / 1.45) : m.amount < 0.7 ? Math.log2(0.7 / m.amount) : 0;
  return faults + 6 * over;
}

/** Takes after which a shot that has not improved stops (and keeps its best take). */
const PLATEAU = 3;

/**
 * Are new takes still getting better? False once the last PLATEAU checked takes
 * all score no better than the best take before them. The app arm spent takes
 * 6–10 of the Rays shot 1 and 5–8 of shot 5 without beating take 3 (QC arena
 * 2026-11-15); the agent and Claude arms stopped earlier and cut a stretch instead.
 */
function improving(seg: Seg): boolean {
  // Newest first (lib/social/clipHistory.ts).
  const scores = [seg.qc, ...(seg.videoHistory ?? []).map((h) => h.qc)].filter((q) => q && !q.error).map((q) => clipScore(q));
  if (scores.length < PLATEAU + 1) return true;
  return Math.min(...scores.slice(0, PLATEAU)) < Math.min(...scores.slice(PLATEAU));
}

const playable = (url: string | null | undefined) => {
  const f = url ? localPath(url) : null;
  return Boolean(f && existsSync(f));
};

/**
 * Autopilot, for a shot out of tries: put back its best take (frames at the
 * frame stage, clip at the clip stage) and keep it. Returns what is still off.
 */
async function keepBestTake(fault: Fault): Promise<Omit<BestTake, 'at'> | null> {
  const seg = fault.seg;
  if (fault.stage === 'frame') {
    const takes = [
      { index: -1, qc: seg.frameQc, ok: Boolean(seg.frameUrl) },
      ...(seg.frameHistory ?? []).map((h, index) => ({ index, qc: h.frameQc, ok: playable(h.frameUrl) })),
    ].filter((t) => t.ok);
    if (!takes.length) return null;
    const best = takes.reduce((a, b) => (takeScore(b.qc?.issues ?? null, STRICT_FRAME_KINDS) < takeScore(a.qc?.issues ?? null, STRICT_FRAME_KINDS) ? b : a));
    if (best.index >= 0) await restoreFrames(seg.id, best.index);
    return { shot: seg.index + 1, segmentId: seg.id, of: takes.length, note: (best.qc?.issues ?? []).map((i) => i.note).join('; ') || 'no finding left' };
  }
  const takes = [
    { index: -1, qc: seg.qc, ok: playable(seg.videoUrl) },
    ...(seg.videoHistory ?? []).map((h, index) => ({ index, qc: h.qc, ok: playable(h.videoUrl) })),
  ].filter((t) => t.ok);
  if (!takes.length) return null;
  const best = takes.reduce((a, b) => (clipScore(b.qc) < clipScore(a.qc) ? b : a));
  if (best.index >= 0) await restoreClip(seg.id, best.index);
  return { shot: seg.index + 1, segmentId: seg.id, of: takes.length, note: (best.qc?.issues ?? []).map((i) => i.note).join('; ') || 'no finding left' };
}

/** A frame or clip whose check did not run (Claude unreachable, a sign-in refresh): never a pass. */
const unchecked = (stage: Stage, g: Seg) =>
  g.mediaSource !== 'reference' &&
  g.state !== 'needs_review' &&
  (stage === 'clip' ? Boolean(g.videoUrl) && (!g.qc || Boolean(g.qc.error)) : Boolean(g.frameUrl) && (!g.frameQc || Boolean(g.frameQc.error)));

const CHECK_RETRIES = 3;
const CHECK_WAIT_MS = 30_000;

/**
 * Check again what was never checked, a few times with a pause (the error
 * seen was "another Claude Code process is refreshing" the sign-in, gone in a
 * minute). The ones still unchecked are returned: they stop the run rather
 * than pass — a check that errored once let a sign-in page through as a clip.
 */
async function checkUnchecked(stage: Stage, runId: string, keep: Set<string>): Promise<Seg[]> {
  for (let attempt = 0; ; attempt++) {
    const { segs } = await loadRun(runId);
    const todo = segs.filter((g) => !keep.has(g.id) && unchecked(stage, g));
    if (!todo.length || attempt >= CHECK_RETRIES) return todo;
    if (attempt > 0) await new Promise((r) => setTimeout(r, CHECK_WAIT_MS));
    for (const g of todo) {
      await (stage === 'clip' ? recheckClip(g.id) : recheckFrames(g.id).then(() => {})).catch((err) =>
        console.error(`[auto-fix] shot ${g.index + 1}: check again failed:`, err instanceof Error ? err.message : err),
      );
    }
  }
}

/** A shot the user changed by hand (clip edit, restore): the auto-fix leaves it alone from now on. */
export async function keepShot(segmentId: string): Promise<void> {
  const [seg] = await db.select({ runId: segments.runId }).from(segments).where(eq(segments.id, segmentId));
  if (!seg) return;
  const { run } = await loadRun(seg.runId);
  const keep = new Set(run?.qcRounds?.keep ?? []);
  if (keep.has(segmentId)) return;
  keep.add(segmentId);
  await saveRounds(seg.runId, { keep: [...keep] });
}

async function setState(runId: string, prev: QcRounds | null, next: Omit<AutoFixState, 'at'>, runName: string): Promise<void> {
  const before = prev?.autoFix;
  await saveRounds(runId, { autoFix: { ...next, at: new Date().toISOString() } });
  const changed = before?.state !== next.state || (next.state === 'stopped' && before?.note !== next.note);
  // The auto-fix let go of the run (stopped on a shot out of tries, the QC agent could not look…):
  // Approve can be pressed now, so a run with Auto approve is approved here.
  if (next.state !== 'working') await approveWhenAllowed(runId);
  if (!changed) return;
  if (next.state === 'stopped') {
    await notifyEvent({ at: Date.now(), account: `run:${runId}`, kind: 'qc-stopped', text: `“${runName}” auto-fix stopped: ${next.note ?? ''} /runs/${runId}` }).catch(() => {});
  } else if (next.state === 'delivered') {
    await notifyEvent({ at: Date.now(), account: `run:${runId}`, kind: 'qc-done', text: `“${runName}” autopilot delivered the video${next.note ? ` — ${next.note}` : ''}. /runs/${runId}` }).catch(() => {});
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
  /** Google Flow plan credits the fix would take (lib/providers/flowCredits.ts); 0 off Flow. */
  flowCredits: number;
  stopped: string | null;
}

/**
 * The user's Stop auto-fix: the run is left as it is now. The takes the auto-fix
 * and the QC agent queued are cancelled (a queued one is refunded, a running one
 * stops at the vendor), the export the autopilot started too, and a QC agent at
 * work sees the mark and leaves (lib/social/qcReview.ts). Nothing more is fixed,
 * approved or exported on its own until resumeAutoFix. Answers the jobs stopped.
 */
export async function stopAutoFix(runId: string): Promise<{ cancelled: number }> {
  const { run } = await loadRun(runId);
  if (!run) return { cancelled: 0 };
  const rounds = run.qcRounds ?? null;
  const all = await db.select().from(jobs).where(and(eq(jobs.runId, runId), inArray(jobs.kind, ['regenerate_segment', 'render_export'])));
  const spent = all.filter((j) => j.kind === 'regenerate_segment' && autoOf(j)).reduce((n, j) => n + charged(j), 0);
  // The mark first: a sweep or the agent that looks now already finds it.
  await saveRounds(runId, { autoFix: { state: 'stopped', note: 'stopped by you — nothing more is fixed, approved or exported on its own', spent: +spent.toFixed(2), at: new Date().toISOString(), byUser: true } });
  const old = timers.get(runId);
  if (old) clearTimeout(old);
  timers.delete(runId);
  const open = all.filter((j) => (j.status === 'queued' || j.status === 'running') && (j.kind === 'regenerate_segment' ? byAutomation(j) : j.id === rounds?.export?.jobId));
  for (const j of open) await cancelJob(j);
  console.log(`[auto-fix] run ${runId}: stopped by the user (${open.length} job${open.length === 1 ? '' : 's'} cancelled)`);
  return { cancelled: open.length };
}

/** Let the auto-fix work on the run again after Stop auto-fix; a QC agent review it ended starts again. Then sweeps. */
export async function resumeAutoFix(runId: string): Promise<void> {
  const { run } = await loadRun(runId);
  const r = run?.qcRounds;
  if (!r?.autoFix?.byUser) return autoFixRun(runId);
  await saveRounds(runId, {
    autoFix: { state: 'working', note: 'resumed', spent: r.autoFix.spent, at: new Date().toISOString() },
    ...(r.agentReview?.byUser ? { agentReview: undefined } : {}),
    ...(r.agentFrameReview?.byUser ? { agentFrameReview: undefined } : {}),
  });
  await autoFixRun(runId);
}


/**
 * Runs whose auto-fix waits on a QC agent review that no longer runs: the process that ran it
 * died (a worker restarted mid-review). Nothing would sweep them again; the worker does, and
 * the sweep starts the review over (reviewBlocks is false for it).
 */
export async function orphanedReviews(): Promise<string[]> {
  const rows = await db.select({ id: runs.id, q: runs.qcRounds }).from(runs).where(inArray(runs.status, ['awaiting_frame_review', 'ready']));
  return rows
    .filter(({ q }) => q?.autoFix?.state === 'working')
    .filter(({ q }) => [q?.agentReview, q?.agentFrameReview].some((r) => r?.state === 'working' && !reviewBlocks(r)))
    .map((r) => r.id);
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

/** After a regeneration or export job: sweep its run. */
export async function autoFixAfterJob(jobId: string): Promise<void> {
  const [job] = await db.select({ runId: jobs.runId, kind: jobs.kind }).from(jobs).where(eq(jobs.id, jobId));
  if (job?.kind === 'regenerate_segment' || job?.kind === 'render_export') await autoFixRun(job.runId);
}

/**
 * Autopilot, every shot green at the clip stage: export, then check the
 * export. Called on each sweep until the export is checked.
 */
async function deliver(runId: string, segs: Seg[], rounds: QcRounds | null, spent: number, runName: string): Promise<void> {
  const key = clipsKey(segs);
  const ex = rounds?.export;
  const note = (rounds?.bestTakes ?? []).filter((b) => segs.some((g) => g.id === b.segmentId)).map((b) => `shot ${b.shot} kept its best of ${b.of} takes (${b.note.slice(0, 160)})`);
  if (rounds?.agentReview?.note) note.push(`QC agent: ${rounds.agentReview.note.slice(0, 400)}`);
  if (ex?.key === key && ex.state === 'checked') return;
  if (ex?.key === key && ex.state === 'rendering' && ex.jobId) {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, ex.jobId));
    if (job && (job.status === 'queued' || job.status === 'running')) return;
    if (!job || job.status !== 'done') {
      await saveRounds(runId, { export: { ...ex, state: 'failed', error: job?.error ?? 'the export job is gone' } });
      await setState(runId, rounds, { state: 'stopped', note: `the export failed: ${job?.error ?? 'job missing'}`, spent }, runName);
      return;
    }
    const [project] = await db
      .select({ exportUrl: projects.exportUrl, speed: projects.speed, exportSpeed: projects.exportSpeed, captionStyle: projects.captionStyle })
      .from(projects)
      .where(eq(projects.runId, runId));
    const exportUrl = project?.exportUrl ?? null;
    if (!exportUrl) {
      await saveRounds(runId, { export: { ...ex, state: 'failed', error: 'the export left no file' } });
      await setState(runId, rounds, { state: 'stopped', note: 'the export left no file', spent }, runName);
      return;
    }
    // At another playback speed the shots sit elsewhere and the reference no longer lines up.
    // That is the editor's playback speed the export was rendered at — not runs.speed, the
    // voice's tempo, which the shot timings already include.
    const played = project?.exportSpeed ?? project?.speed ?? 1;
    const speed = played > 0 ? played : 1;
    // Each shot against its own stretch of the reference (a clone that skipped shots is on its own timeline).
    const { shots, referenceUrl } = await exportReference(runId, segs, speed);
    const res = await checkExport({ exportUrl, shots, referenceUrl, captions: plainCaptions(segs, speed, project?.captionStyle?.overlayLook === 'caption') }).catch((err) => ({ verdict: 'warn' as const, issues: [], error: err instanceof Error ? err.message : String(err) }));
    const next = await saveRounds(runId, { export: { key, exportUrl, state: 'checked', jobId: ex.jobId, verdict: res.verdict, issues: res.issues, checkedAt: new Date().toISOString() } });
    if (res.verdict === 'fail') {
      const why = res.issues.filter((i) => i.severity === 'severe').map((i) => i.note).join('; ');
      await setState(runId, next, { state: 'stopped', note: `the export check failed: ${why}`, spent }, runName);
      return;
    }
    const left = [...note, ...res.issues.map((i) => i.note)];
    // What this video teaches the next one (lib/social/lessons.ts): into the template's shot notes.
    const { learnFromRun } = await import('../social/lessons');
    const lessons = await learnFromRun(runId).catch((err) => {
      console.error(`[auto-fix] ${runName}: lessons failed:`, err instanceof Error ? err.message : err);
      return null;
    });
    const learned = lessons?.shots.length ? `${lessons.shots.length} lesson${lessons.shots.length === 1 ? '' : 's'} saved${lessons.templateId ? ' to the template' : ''}` : null;
    const parts = [left.length ? `still off: ${left.join(' · ')}` : null, learned].filter(Boolean);
    await setState(runId, next, { state: 'delivered', note: parts.length ? parts.join(' — ') : null, spent }, runName);
    return;
  }
  // An export already made (or on its way) from these very clips — one the user asked for — is the one checked.
  const lastChange = Math.max(...segs.map((g) => g.updatedAt.getTime()));
  const [existing] = (await db.select().from(jobs).where(and(eq(jobs.runId, runId), eq(jobs.kind, 'render_export'))))
    .filter((j) => j.status === 'queued' || j.status === 'running' || (j.status === 'done' && j.createdAt.getTime() >= lastChange))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const jobId = existing?.id ?? (await enqueueExport(runId)).jobId;
  const next = await saveRounds(runId, { export: { key, exportUrl: null, state: 'rendering', jobId } });
  if (existing?.status === 'done') return deliver(runId, segs, next, spent, runName);
  await setState(runId, next, { state: 'working', note: 'every shot passed — exporting', spent }, runName);
}

async function sweep(runId: string, dry: boolean, depth = 0): Promise<{ stage: Stage | null; plan: AutoFixPlan[]; waiting: boolean }> {
  let s = readAutoFixSettings();
  const none = { stage: null, plan: [], waiting: false };
  if (!s.enabled && !dry) {
    await approveWhenAllowed(runId);
    return none;
  }
  const loaded = await loadRun(runId);
  const run = loaded.run;
  let segs = loaded.segs;
  if (!run) return none;
  // The fallback of this run: the saved one, or under the Standard picked from the run's own model.
  s = { ...s, fallbackVideo: fallbackFor(s, run.videoProvider ?? getSetting('VIDEO_PROVIDER')) };
  // Stopped by the user (Stop auto-fix): the run stays as they left it until they resume.
  if (!dry && run.qcRounds?.autoFix?.byUser && run.qcRounds.autoFix.state === 'stopped') return none;
  // A QC arena's shared start stays as drawn: it is copied, never fixed. Every arm runs the auto-fix.
  if (run.qcRounds?.arena?.arm === 'base' || run.qcRounds?.arena?.autoFix === false) return none;
  const stage: Stage | null = run.status === 'awaiting_frame_review' ? 'frame' : run.status === 'ready' ? 'clip' : null;
  if (stage === 'frame' && !s.frames && !dry) await approveWhenAllowed(runId);
  if (!stage || (stage === 'frame' && !s.frames) || (stage === 'clip' && !s.clips)) return { ...none, stage };
  const autopilot = s.autopilot && !dry;
  // The frame stage of the autopilot, also for a run that asks for it alone (an import row's
  // "Auto approve": frames approved once they pass, the clips made; export stays the user's).
  const framePilot = (s.autopilot || Boolean(run.qcRounds?.autoApprove)) && !dry;

  const runJobs = await db.select().from(jobs).where(and(eq(jobs.runId, runId), inArray(jobs.kind, ['regenerate_segment', 'render_export'])));
  const segJobs = runJobs.filter((j) => j.kind === 'regenerate_segment');
  // One sweep at a time per run: the job that finishes last sweeps again.
  if (segJobs.some((j) => j.status === 'queued' || j.status === 'running') || segs.some((g) => ['queued', 'frame_working', 'video_working'].includes(g.state))) {
    return { stage, plan: [], waiting: true };
  }

  let rounds = run.qcRounds ?? null;
  // The QC agent is reviewing this stage (autopilot: the frames before the clips, the clips
  // before export): its own fixes, left alone.
  const review = stage === 'frame' ? rounds?.agentFrameReview : rounds?.agentReview;
  if (reviewBlocks(review)) return { stage, plan: [], waiting: true };
  // It finished the frames: its judgment stands (it saw what the checks flagged) — make the clips.
  if (framePilot && stage === 'frame' && review?.state === 'done') {
    await setState(runId, rounds, { state: 'working', note: `the QC agent reviewed the frames — making the clips${review.note ? ` (${review.note.slice(0, 300)})` : ''}`, spent: +segJobs.filter((j) => autoOf(j)).reduce((n, j) => n + charged(j), 0).toFixed(2) }, run.name);
    await db.update(runs).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_frame_review')));
    return { stage, plan: [], waiting: false };
  }
  // It could not review the frames (no Claude, sign-in gone, errors): the clips are the money,
  // so nobody pays for them unseen. The run waits at frame review for the user's Approve.
  if (framePilot && stage === 'frame' && review?.state === 'failed' && s.agentFrameReview && !run.qcRounds?.arena) {
    const spentSoFar = +segJobs.filter((j) => autoOf(j)).reduce((n, j) => n + charged(j), 0).toFixed(2);
    if (!dry) await setState(runId, rounds, { state: 'stopped', note: `no clip is made until you approve the frames: ${(review.note ?? 'the QC agent could not review them').replace(/^the QC agent stopped without finishing/, 'the QC agent could not review them').slice(0, 400)}`, spent: spentSoFar }, run.name);
    return { stage, plan: [], waiting: false };
  }
  let spent = segJobs.filter((j) => autoOf(j)).reduce((n, j) => n + charged(j), 0);
  // Flow plan credits, counted apart (Flow is priced $0): the auto-fix's takes and the QC agent's.
  // A QC arena has its own per-shot limit, the same for every arm.
  const flowCap = run.qcRounds?.arena ? 0 : s.flowCredits;
  let flowSpent = segJobs.filter(byAutomation).reduce((n, j) => n + flowOfJob(j, segs, run), 0);
  const keep = new Set(rounds?.keep ?? []);

  // Nothing passes unchecked: check again, then work from what the checks found.
  let blind = segs.filter((g) => !keep.has(g.id) && unchecked(stage, g));
  if (blind.length && !dry) {
    blind = await checkUnchecked(stage, runId, keep);
    segs = (await loadRun(runId)).segs;
  }
  let faults = stage === 'frame' ? frameFaults(segs, s.strict) : clipFaults(segs, s.strict, s.holdDisputed);
  for (const g of blind) {
    const error = (stage === 'clip' ? g.qc?.error : g.frameQc?.error) ?? 'never checked';
    if (!faults.some((f) => f.seg.id === g.id)) faults.push({ seg: g, stage, signal: 'unchecked', reason: `the QC could not run: ${error}` });
  }

  // The whole-run rounds, once every shot passes alone. Each runs again only
  // when what it looked at changed.
  if (!faults.filter((f) => !keep.has(f.seg.id)).length && s.rounds) {
    if (stage === 'frame') {
      if (rounds?.frames?.key !== framesKey(segs) || rounds.frames.error) rounds = await saveRounds(runId, { frames: await framesRound(runId, segs) });
      if (rounds.frames?.error && segs[0]) faults.push({ seg: segs[0], stage, signal: 'unchecked', reason: `the all-frames round could not run: ${rounds.frames.error}` });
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
      if (!faults.filter((f) => !keep.has(f.seg.id)).length) {
        if (rounds?.clips?.key !== clipsKey(segs) || rounds.clips.error) rounds = await saveRounds(runId, { clips: await clipsRound(runId, segs) });
        if (rounds.clips?.error && segs[0]) faults.push({ seg: segs[0], stage, signal: 'unchecked', reason: `the all-clips round could not run: ${rounds.clips.error}` });
        for (const i of rounds.clips?.issues ?? []) {
          const seg = segs[i.shot - 1];
          if (seg && i.severity === 'severe') faults.push({ seg, stage, signal: 'round', reason: `all-clips round: ${i.note}` });
        }
      }
    }
    faults = faults.filter((f, i) => faults.findIndex((g) => g.seg.id === f.seg.id) === i);
  }

  // Shots the user keeps as they are (run page: Keep as is, or changed by hand).
  faults = faults.filter((f) => !keep.has(f.seg.id));

  // A take red only for findings the check often gets wrong: looked at once more before a
  // paid fix (Settings › secondLook). Not in a QC arena, whose arms are compared as they are.
  if (!dry && s.secondLook && !run.qcRounds?.arena && depth < 4) {
    const looks = faults.map((f) => ({ f, red: secondLookOf(f, s) })).filter((x): x is { f: Fault; red: { kind: string; note: string }[] } => Boolean(x.red));
    if (looks.length) {
      await Promise.all(looks.map((x) => takeSecondLook(x.f, x.red, s)));
      return sweep(runId, dry, depth + 1);
    }
  }

  // Free first: a better stretch of the vendor's clip, checked like a new clip.
  if (!dry && stage === 'clip' && s.freeFixes && depth < 3) {
    // Each shot against its own stretch of the reference (a clone that skipped shots is on its own timeline).
    const refRun = await runReference(runId).catch(() => null);
    let fixed = false;
    for (const f of faults) {
      const seg = f.seg;
      const win = refRun ? shotWindow(seg, refRun.sameTimeline) : null;
      if (!refRun || !win || !seg.rawVideoUrl || !seg.frameUrl || !(seg.sceneUrl || seg.fitToShot) || f.signal === 'refused' || f.signal === 'failed') continue;
      if (rounds?.windows?.[seg.id]?.raw === seg.rawVideoUrl) continue;
      const picked = await tryWindow(seg, { url: refRun.url, startS: win.startS }, s).catch((err) => {
        console.error(`[auto-fix] shot ${seg.index + 1}: free fix failed:`, err instanceof Error ? err.message : err);
        return null;
      });
      rounds = await saveRounds(runId, { windows: { ...(rounds?.windows ?? {}), [seg.id]: { raw: seg.rawVideoUrl, picked, at: new Date().toISOString() } } });
      if (picked) fixed = true;
    }
    // The shots changed: look again from the top (rounds included).
    if (fixed) return sweep(runId, dry, depth + 1);
  }

  if (!faults.length) {
    if (dry) return { stage, plan: [], waiting: false };
    if (framePilot && stage === 'frame') {
      // Before any clip is paid for, once: the QC agent's look at the frames. Not in a QC
      // arena. A review that failed stops above (the user approves); one gone stale starts again.
      if (s.agentFrameReview && !run.qcRounds?.arena && (!review || review.state === 'working')) {
        const { startAgentReview } = await import('../social/qcReview');
        await setState(runId, rounds, { state: 'working', note: 'the frames passed the automatic checks — the QC agent is reviewing them and may redraw some (a redrawn frame can show a red check until it is looked at again) before the clips are made', spent: +spent.toFixed(2) }, run.name);
        await startAgentReview(runId, s.agentFrameGens, (id) => autoFixRun(id), 'frame');
        return { stage, plan: [], waiting: true };
      }
      await setState(runId, rounds, { state: 'working', note: 'every frame passed — making the clips', spent: +spent.toFixed(2) }, run.name);
      // As POST /api/runs/:id/approve does: the worker resumes the run and makes the clips.
      await db.update(runs).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_frame_review')));
      return { stage, plan: [], waiting: false };
    }
    if (autopilot && stage === 'clip') {
      // Before export, once: the QC agent's look (lib/social/qcReview.ts). Not in a QC
      // arena, whose arms are compared without it; not when it already ran (or died).
      if (s.agentReview && !run.qcRounds?.arena && (!review || review.state === 'working')) {
        const { startAgentReview } = await import('../social/qcReview');
        await setState(runId, rounds, { state: 'working', note: 'the shots passed the automatic checks — the QC agent is reviewing the clips and may remake some before export', spent: +spent.toFixed(2) }, run.name);
        await startAgentReview(runId, s.agentGens, (id) => autoFixRun(id));
        return { stage, plan: [], waiting: true };
      }
      await deliver(runId, segs, rounds, +spent.toFixed(2), run.name);
      return { stage, plan: [], waiting: false };
    }
    await setState(runId, rounds, { state: 'done', note: null, spent: +spent.toFixed(2) }, run.name);
    return { stage, plan: [], waiting: false };
  }

  const fallbackDead = await fallbackSpent(s.fallbackVideo.trim());
  const stopped: string[] = [];
  const stoppedFaults: Fault[] = [];
  const plan: AutoFixPlan[] = [];
  let queued = 0;
  // End frames dropped at the frame stage: nothing to queue, the shot just stops being red.
  let dropped = 0;
  const waiting: string[] = [];
  let waitUntil = Infinity;
  for (const fault of faults) {
    const all = segJobs.filter((j) => j.segmentId === fault.seg.id && j.status !== 'cancelled');
    // A take that never reached the vendor (every account busy or resting) is not a try.
    const mine = all.filter((j) => !notSentJob(j));
    // Accounts busy: wait for them rather than queue again at once (each would fail the same second).
    const last = [...all].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    // The fallback's account could not take it: the next try goes back to the run's own model at once.
    const fallbackRefused = Boolean(last && last.status === 'failed' && SPENT.test(last.error ?? '') && typeof last.payload?.videoProvider === 'string' && last.payload.videoProvider !== run.videoProvider);
    if (!dry && last && notSentJob(last) && !fallbackRefused) {
      const until = (last.finishedAt ?? last.createdAt).getTime() + busyWaitMs(last.error);
      if (Date.now() < until) {
        waiting.push(`shot ${fault.seg.index + 1}`);
        waitUntil = Math.min(waitUntil, until);
        continue;
      }
    }
    // The network failed take after take (not tries, so maxTries never ends it): stop rather than wait forever.
    const netFails = all.filter((j) => notSentJob(j) && (networkFailed(j.error ?? '') || SPENT.test(j.error ?? ''))).length;
    if (netFails >= NETWORK_STOP) {
      const shotName = `shot ${fault.seg.index + 1}`;
      plan.push({ shot: fault.seg.index + 1, stage: fault.stage, signal: fault.signal, reason: fault.reason, approach: null, attempt: 0, credits: 0, flowCredits: 0, stopped: `the network failed ${netFails} times` });
      stopped.push(`${shotName}: the network failed ${netFails} times (${(last?.error ?? '').slice(0, 80)}) — check the key's server or proxy, then Resume`);
      continue;
    }
    const ofStage = mine.filter((j) => Boolean(j.payload?.frameOnly) === (fault.stage === 'frame'));
    const attempt = ofStage.length + 2; // the first generation was try 1
    const shot = `shot ${fault.seg.index + 1}`;
    const row: AutoFixPlan = { shot: fault.seg.index + 1, stage: fault.stage, signal: fault.signal, reason: fault.reason, approach: null, attempt, credits: 0, flowCredits: 0, stopped: null };
    plan.push(row);
    const stop = (why: string) => {
      row.stopped = why;
      stopped.push(`${shot}: ${why}`);
      stoppedFaults.push(fault);
    };
    if (fault.signal === 'unchecked') {
      stop(fault.reason);
      continue;
    }
    // In a QC arena the limit is the arena's: generations after the first, per shot (also enforced in enqueueRegenerate).
    const maxTries = run.qcRounds?.arena ? run.qcRounds.arena.maxGens + 1 : s.maxTries;
    if (attempt > maxTries) {
      stop(`${maxTries} tries used (${fault.reason.slice(0, 120)})`);
      continue;
    }
    // The same problem on take after take: the model's limit, not bad luck (Settings › repeatStop).
    if (s.repeatStop > 0 && !run.qcRounds?.arena) {
      // Too still / too much motion, or played too fast: measured, so counted from the fixes made for it.
      const measuredRepeats = fault.signal === 'motion' || fault.signal === 'speed' ? ofStage.map(autoOf).filter((a) => a?.signal === fault.signal).length + 1 : 0;
      if (measuredRepeats >= s.repeatStop) {
        stop(`the same ${fault.signal === 'speed' ? 'speed' : 'motion'} problem on ${measuredRepeats} takes — another take is unlikely to fix it (${fault.reason.slice(0, 120)})`);
        continue;
      }
      if (fault.stage === 'clip') {
        const rep = repeatedClipProblem(fault.seg, s.repeatStop);
        if (rep) {
          stop(`the same problem on ${rep.count} takes — ${rep.label}; another take is unlikely to fix it`);
          continue;
        }
      } else if (!NOT_A_FINDING.has(fault.signal)) {
        const n = frameRepeats(fault.seg, fault.signal, s.strict);
        if (n >= s.repeatStop) {
          stop(`the same finding (${fault.signal.replace(/_/g, ' ')}) on ${n} drawings — another redraw is unlikely to fix it (${fault.reason.slice(0, 120)})`);
          continue;
        }
      }
    }
    if (fault.stage === 'clip' && !improving(fault.seg)) {
      stop(`the last ${PLATEAU} takes were no better than an earlier one (${fault.reason.slice(0, 120)})`);
      continue;
    }
    const history = ofStage.map(autoOf).filter((a): a is AutoFixAttempt => Boolean(a));
    const provider = providerOf(mine, run.videoProvider);
    const approach = approachFor(fault, history, s, provider, fallbackDead);
    if (!approach) {
      stop(
        fault.signal === 'failed' && MAYBE_CHARGED.test(fault.reason)
          ? fault.reason.slice(0, 240)
          : `the same fault keeps coming back and every approach was tried (${fault.reason.slice(0, 120)})`,
      );
      continue;
    }
    const cost = costOf(fault, approach, run);
    row.approach = approach;
    row.credits = cost;
    if (s.budget > 0 && spent + cost > s.budget) {
      row.approach = null;
      stop(`the next fix (${cost} credits) would pass the auto-fix budget of ${s.budget} credits`);
      continue;
    }
    // Flow is priced $0, so the budget above never stops it: its plan credits have their own limit.
    const flow = flowCostOf(fault, approach, run, provider, s.fallbackVideo.trim());
    row.flowCredits = flow;
    if (flowCap > 0 && flow > 0 && flowSpent + flow > flowCap) {
      row.approach = null;
      stop(flowCapNote(flow, flowCap));
      continue;
    }
    if (dry) {
      spent += cost;
      flowSpent += flow;
      continue;
    }
    if (fault.stage === 'frame' && approach === 'drop_end_frame') {
      await db.update(segments).set({ endFrameToVideo: false, ...(fault.seg.frameQc ? { frameQc: { ...fault.seg.frameQc, endDropped: true } } : {}) }).where(eq(segments.id, fault.seg.id));
      console.log(`[auto-fix] ${shot}: start and end frames do not match after a redraw — the clip will be made from the start frame only`);
      row.credits = 0;
      row.flowCredits = 0;
      dropped++;
      continue;
    }
    try {
      spent += await queueFix(fault, approach, attempt, provider, s.fallbackVideo.trim());
      flowSpent += flow;
      queued++;
    } catch (err) {
      row.approach = null;
      stop(`could not queue the fix — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (dry) return { stage, plan, waiting: false };
  // Nothing in flight and a shot stopped being red: carry on (approve) from a fresh look.
  if (dropped && !queued && depth < 3) return sweep(runId, false, depth + 1);

  // Autopilot: a shot out of tries keeps its best take, and the run goes on.
  if (autopilot && s.bestTake && stoppedFaults.length) {
    const kept: BestTake[] = [];
    for (const f of stoppedFaults.filter((x) => x.signal !== 'unchecked')) {
      const best = await keepBestTake(f).catch((err) => {
        console.error(`[auto-fix] shot ${f.seg.index + 1}: best take failed:`, err instanceof Error ? err.message : err);
        return null;
      });
      if (best) kept.push({ ...best, at: new Date().toISOString() });
    }
    if (kept.length) {
      const keepNow = new Set([...(rounds?.keep ?? []), ...kept.map((k) => k.segmentId)]);
      const others = (rounds?.bestTakes ?? []).filter((b) => !kept.some((k) => k.segmentId === b.segmentId));
      rounds = await saveRounds(runId, { keep: [...keepNow], bestTakes: [...others, ...kept] });
      // Nothing else in flight: carry on (approve / export) from a fresh look.
      if (!queued && depth < 3) return sweep(runId, false, depth + 1);
    }
  }

  if (waiting.length) {
    sweepLater(runId, waitUntil);
    const note = [`${waiting.join(', ')}: waiting for a free account`, ...stopped].join(' · ');
    await setState(runId, rounds, { state: 'working', note, spent: +spent.toFixed(2) }, run.name);
    return { stage, plan, waiting: true };
  }
  if (queued) await setState(runId, rounds, { state: 'working', note: stopped.length ? stopped.join(' · ') : null, spent: +spent.toFixed(2) }, run.name);
  else await setState(runId, rounds, { state: 'stopped', note: stopped.join(' · '), spent: +spent.toFixed(2) }, run.name);
  return { stage, plan, waiting: false };
}

/**
 * "Auto approve" (an import row's flag, runs.qc_rounds.autoApprove): Approve is pressed for the
 * user as soon as it could be pressed — every frame drawn, none being drawn, and the auto-fix /
 * QC agent not at work (finished, stopped, or turned off). Also when a frame still has a red
 * check: the owner's call (2026-11-21), "when it can go on to the videos, press the button".
 * The automatic checks and fixes still run first; the frame-stage autopilot path (frames all
 * green → the QC agent's look → approve) is taken before this when nothing is red.
 */
async function approveWhenAllowed(runId: string): Promise<void> {
  const { run, segs } = await loadRun(runId);
  if (!run || run.status !== 'awaiting_frame_review' || !run.qcRounds?.autoApprove) return;
  const fix = run.qcRounds.autoFix;
  // The user stopped the auto-fix: Approve is theirs to press.
  if (fix?.byUser && fix.state === 'stopped') return;
  if (fix?.state === 'working' && Date.now() - new Date(fix.at).getTime() < 30 * 60_000) return;
  const review = run.qcRounds.agentFrameReview;
  if (review?.state === 'working' && Date.now() - new Date(review.startedAt).getTime() < 3 * 3_600_000) return;
  if (segs.some((g) => ['queued', 'frame_working', 'video_working'].includes(g.state))) return;
  if (segs.some((g) => !g.frameUrl)) return;
  const [moved] = await db
    .update(runs)
    .set({ status: 'approved', updatedAt: new Date() })
    .where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_frame_review')))
    .returning({ id: runs.id });
  if (!moved) return;
  const red = segs.filter((g) => g.frameQc?.verdict === 'fail').map((g) => g.index + 1);
  console.log(`[auto-fix] run ${runId}: auto approve — making the clips${red.length ? ` (shot ${red.join(', ')} still red)` : ''}`);
  await notifyEvent({
    at: Date.now(),
    account: `run:${runId}`,
    kind: 'qc-done',
    text: `“${run.name}” approved on its own (Auto approve)${red.length ? ` with shot ${red.join(', ')} still flagged` : ''} — the clips are being made. /runs/${runId}`,
  }).catch(() => {});
}
