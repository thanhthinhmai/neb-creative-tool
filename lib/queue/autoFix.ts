import { existsSync } from 'node:fs';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { jobs, projects, runs, segments } from '../db/schema';
import { currentPriceSheet } from '../domain/priceSheet';
import { estimateFrameRedraw, estimateRegen } from '../domain/pricing';
import type { GenLength } from '../domain/types';
import { notifyEvent } from '../notify';
import { readAutoFixSettings, type AutoFixSettings } from '../settings/autoFix';
import { bestWindows } from '../social/autoWindow';
import { checkClip, markSuggestionsTaken, qcFlags, qcReferenceFor, recheckFrames } from '../social/clipQc';
import type { AutoFixAttempt, AutoFixState, BestTake, ClipQc, FrameQc, QcRounds } from '../social/clipQcTypes';
import { checkExport } from '../social/exportQc';
import { localPath } from '../storage';
import { editClip, enqueueExport, enqueueRegenerate, recheckClip, restoreClip, restoreFrames } from './editorOps';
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
 *      auto-fix spend would pass the budget; else queues the fix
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
 */
const STRICT_CLIP_KINDS = new Set(['motion_mismatch', 'camera_mismatch', 'ending_wrong', 'frame_jump', 'extra_hands', 'hand_deformed', 'face_changed', 'object_appeared']);
const STRICT_FRAME_KINDS = new Set(['wrong_side', 'design_wrong', 'character_wrong', 'proportions', 'material_wrong']);

const autoOf = (j: Job): AutoFixAttempt | null => (j.payload?.autoFix as AutoFixAttempt | undefined) ?? null;

/** Charged unless refunded (cancelled, or failed before reaching the vendor) — as lib/queue/shotCosts.ts counts it. */
const charged = (j: Job) => (j.status === 'cancelled' || (j.status === 'failed' && j.vendorCalls === 0) ? 0 : j.chargedCredits ?? 0);

/** The findings of a check that make it red: severe ones, and in strict mode the minor ones of the strict kinds. */
function redIssues<T extends { severity: string; kind: string }>(issues: T[], strict: boolean, kinds: Set<string>): T[] {
  const severe = issues.filter((i) => i.severity === 'severe');
  if (severe.length || !strict) return severe;
  return issues.filter((i) => kinds.has(i.kind));
}

const clipRed = (qc: ClipQc | null | undefined, strict: boolean) => (qc ? redIssues(qc.issues, strict, STRICT_CLIP_KINDS) : []);
const frameRed = (qc: FrameQc | null | undefined, strict: boolean) => (qc ? redIssues(qc.issues, strict, STRICT_FRAME_KINDS) : []);

function frameFaults(segs: Seg[], strict: boolean): Fault[] {
  const out: Fault[] = [];
  for (const seg of segs) {
    if (seg.state === 'needs_review' && (seg.qualityFlags ?? []).includes('frame_failed')) {
      out.push({ seg, stage: 'frame', signal: REFUSED.test(seg.error ?? '') ? 'refused' : 'failed', reason: seg.error ?? 'the frame failed' });
      continue;
    }
    const red = frameRed(seg.frameQc, strict);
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

function clipFaults(segs: Seg[], strict: boolean): Fault[] {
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
    const red = clipRed(seg.qc, strict);
    if (!red.length) continue;
    out.push({ seg, stage: 'clip', signal: red[0].kind, reason: red.map((i) => i.note).join('; ') });
  }
  return out;
}

/** The approach for this try, or null when every approach was tried for this fault. */
function approachFor(fault: Fault, history: AutoFixAttempt[], s: AutoFixSettings, provider: string | null): string | null {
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
  // Refused again and again (Flow "prominent people" on a real team's jersey worn by a
  // person — 5 refusals on the Rays clone, Grok made it first try): another video model.
  const fallback = s.fallbackVideo.trim();
  if (fault.signal === 'refused' && fallback && provider !== fallback && same.length + 1 >= limit) return 'switch_provider';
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

/** The video model this shot's takes are made with: the last one the auto-fix switched it to, else the run's. */
function providerOf(segJobs: Job[], runProvider: string | null): string | null {
  const last = [...segJobs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).find((j) => typeof j.payload?.videoProvider === 'string');
  return (last?.payload.videoProvider as string | undefined) ?? runProvider;
}

async function queueFix(fault: Fault, approach: string, attempt: number, provider: string | null, fallback: string): Promise<number> {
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
          mode: approach === 'redraw_frame' ? 'frame_and_video' : 'video_only',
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
async function tryWindow(seg: Seg, referenceUrl: string, s: AutoFixSettings): Promise<string | null> {
  const picks = await bestWindows(seg, referenceUrl, { speedMin: s.speedMin, speedMax: s.speedMax }, 3);
  for (const p of picks) {
    // Only a stretch that measures clearly better than the one in use, and clean.
    if (p.score >= p.currentScore - 0.3) break;
    if (p.issues.some((i) => i.severity === 'severe' && i.kind !== 'other')) break;
    const post = { ...(seg.post ?? {}), fromS: p.fromS, toS: p.toS };
    const { videoUrl } = await editClip(seg.id, post, false);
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
      person: seg.shotType === 'character',
      referenceUrl,
    });
    if (qc.error || clipRed(qc, s.strict).length) continue;
    const applied = await editClip(seg.id, post, true);
    await db.update(segments).set({ qc, qualityFlags: qcFlags(qc), updatedAt: new Date() }).where(eq(segments.id, seg.id));
    console.log(`[auto-fix] shot ${seg.index + 1}: free fix, seconds ${p.fromS}–${p.toS} of the vendor clip (${p.speed}×) → ${applied.videoUrl}`);
    return `${p.fromS}-${p.toS}`;
  }
  return null;
}

/** A take's faults as one number: lower is better. Unchecked takes rank last. */
function takeScore(issues: { severity: string; kind: string }[] | null, strictKinds: Set<string>): number {
  if (!issues) return 1000;
  return issues.reduce((n, i) => n + (i.severity === 'severe' ? 10 : strictKinds.has(i.kind) ? 3 : 1), 0);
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
  const best = takes.reduce((a, b) => (takeScore(b.qc?.issues ?? null, STRICT_CLIP_KINDS) < takeScore(a.qc?.issues ?? null, STRICT_CLIP_KINDS) ? b : a));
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

/** After a regeneration or export job: sweep its run. */
export async function autoFixAfterJob(jobId: string): Promise<void> {
  const [job] = await db.select({ runId: jobs.runId, kind: jobs.kind }).from(jobs).where(eq(jobs.id, jobId));
  if (job?.kind === 'regenerate_segment' || job?.kind === 'render_export') await autoFixRun(job.runId);
}

/**
 * Autopilot, every shot green at the clip stage: export, then check the
 * export. Called on each sweep until the export is checked.
 */
async function deliver(runId: string, segs: Seg[], rounds: QcRounds | null, spent: number, runName: string, runSpeed: number): Promise<void> {
  const key = clipsKey(segs);
  const ex = rounds?.export;
  const note = (rounds?.bestTakes ?? []).filter((b) => segs.some((g) => g.id === b.segmentId)).map((b) => `shot ${b.shot} kept its best of ${b.of} takes (${b.note.slice(0, 160)})`);
  if (ex?.key === key && ex.state === 'checked') return;
  if (ex?.key === key && ex.state === 'rendering' && ex.jobId) {
    const [job] = await db.select().from(jobs).where(eq(jobs.id, ex.jobId));
    if (job && (job.status === 'queued' || job.status === 'running')) return;
    if (!job || job.status !== 'done') {
      await saveRounds(runId, { export: { ...ex, state: 'failed', error: job?.error ?? 'the export job is gone' } });
      await setState(runId, rounds, { state: 'stopped', note: `the export failed: ${job?.error ?? 'job missing'}`, spent }, runName);
      return;
    }
    const [project] = await db.select({ exportUrl: projects.exportUrl }).from(projects).where(eq(projects.runId, runId));
    const exportUrl = project?.exportUrl ?? null;
    if (!exportUrl) {
      await saveRounds(runId, { export: { ...ex, state: 'failed', error: 'the export left no file' } });
      await setState(runId, rounds, { state: 'stopped', note: 'the export left no file', spent }, runName);
      return;
    }
    // At another playback speed the shots sit elsewhere and the reference no longer lines up.
    const speed = runSpeed > 0 ? runSpeed : 1;
    const shots = segs.map((g) => ({ startS: g.startS / speed, endS: g.endS / speed }));
    const referenceUrl = speed === 1 ? await qcReferenceFor(runId).catch(() => null) : null;
    const res = await checkExport({ exportUrl, shots, referenceUrl }).catch((err) => ({ verdict: 'warn' as const, issues: [], error: err instanceof Error ? err.message : String(err) }));
    const next = await saveRounds(runId, { export: { key, exportUrl, state: 'checked', jobId: ex.jobId, verdict: res.verdict, issues: res.issues, checkedAt: new Date().toISOString() } });
    if (res.verdict === 'fail') {
      const why = res.issues.filter((i) => i.severity === 'severe').map((i) => i.note).join('; ');
      await setState(runId, next, { state: 'stopped', note: `the export check failed: ${why}`, spent }, runName);
      return;
    }
    const left = [...note, ...res.issues.map((i) => i.note)];
    await setState(runId, next, { state: 'delivered', note: left.length ? `still off: ${left.join(' · ')}` : null, spent }, runName);
    return;
  }
  // An export already made (or on its way) from these very clips — one the user asked for — is the one checked.
  const lastChange = Math.max(...segs.map((g) => g.updatedAt.getTime()));
  const [existing] = (await db.select().from(jobs).where(and(eq(jobs.runId, runId), eq(jobs.kind, 'render_export'))))
    .filter((j) => j.status === 'queued' || j.status === 'running' || (j.status === 'done' && j.createdAt.getTime() >= lastChange))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const jobId = existing?.id ?? (await enqueueExport(runId)).jobId;
  const next = await saveRounds(runId, { export: { key, exportUrl: null, state: 'rendering', jobId } });
  if (existing?.status === 'done') return deliver(runId, segs, next, spent, runName, runSpeed);
  await setState(runId, next, { state: 'working', note: 'every shot passed — exporting', spent }, runName);
}

async function sweep(runId: string, dry: boolean, depth = 0): Promise<{ stage: Stage | null; plan: AutoFixPlan[]; waiting: boolean }> {
  const s = readAutoFixSettings();
  const none = { stage: null, plan: [], waiting: false };
  if (!s.enabled && !dry) return none;
  const loaded = await loadRun(runId);
  const run = loaded.run;
  let segs = loaded.segs;
  if (!run) return none;
  const stage: Stage | null = run.status === 'awaiting_frame_review' ? 'frame' : run.status === 'ready' ? 'clip' : null;
  if (!stage || (stage === 'frame' && !s.frames) || (stage === 'clip' && !s.clips)) return { ...none, stage };
  const autopilot = s.autopilot && !dry;

  const runJobs = await db.select().from(jobs).where(and(eq(jobs.runId, runId), inArray(jobs.kind, ['regenerate_segment', 'render_export'])));
  const segJobs = runJobs.filter((j) => j.kind === 'regenerate_segment');
  // One sweep at a time per run: the job that finishes last sweeps again.
  if (segJobs.some((j) => j.status === 'queued' || j.status === 'running') || segs.some((g) => ['queued', 'frame_working', 'video_working'].includes(g.state))) {
    return { stage, plan: [], waiting: true };
  }

  let rounds = run.qcRounds ?? null;
  let spent = segJobs.filter((j) => autoOf(j)).reduce((n, j) => n + charged(j), 0);
  const keep = new Set(rounds?.keep ?? []);

  // Nothing passes unchecked: check again, then work from what the checks found.
  let blind = segs.filter((g) => !keep.has(g.id) && unchecked(stage, g));
  if (blind.length && !dry) {
    blind = await checkUnchecked(stage, runId, keep);
    segs = (await loadRun(runId)).segs;
  }
  let faults = stage === 'frame' ? frameFaults(segs, s.strict) : clipFaults(segs, s.strict);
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

  // Free first: a better stretch of the vendor's clip, checked like a new clip.
  if (!dry && stage === 'clip' && s.freeFixes && depth < 3) {
    const referenceUrl = await qcReferenceFor(runId).catch(() => null);
    let fixed = false;
    for (const f of faults) {
      const seg = f.seg;
      if (!referenceUrl || !seg.rawVideoUrl || !seg.frameUrl || !(seg.sceneUrl || seg.fitToShot) || f.signal === 'refused' || f.signal === 'failed') continue;
      if (rounds?.windows?.[seg.id]?.raw === seg.rawVideoUrl) continue;
      const picked = await tryWindow(seg, referenceUrl, s).catch((err) => {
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
    if (autopilot && stage === 'frame') {
      await setState(runId, rounds, { state: 'working', note: 'every frame passed — making the clips', spent: +spent.toFixed(2) }, run.name);
      // As POST /api/runs/:id/approve does: the worker resumes the run and makes the clips.
      await db.update(runs).set({ status: 'approved', updatedAt: new Date() }).where(and(eq(runs.id, runId), eq(runs.status, 'awaiting_frame_review')));
      return { stage, plan: [], waiting: false };
    }
    if (autopilot && stage === 'clip') {
      await deliver(runId, segs, rounds, +spent.toFixed(2), run.name, run.speed ?? 1);
      return { stage, plan: [], waiting: false };
    }
    await setState(runId, rounds, { state: 'done', note: null, spent: +spent.toFixed(2) }, run.name);
    return { stage, plan: [], waiting: false };
  }

  const stopped: string[] = [];
  const stoppedFaults: Fault[] = [];
  const plan: AutoFixPlan[] = [];
  let queued = 0;
  for (const fault of faults) {
    const mine = segJobs.filter((j) => j.segmentId === fault.seg.id && j.status !== 'cancelled');
    const ofStage = mine.filter((j) => Boolean(j.payload?.frameOnly) === (fault.stage === 'frame'));
    const attempt = ofStage.length + 2; // the first generation was try 1
    const shot = `shot ${fault.seg.index + 1}`;
    const row: AutoFixPlan = { shot: fault.seg.index + 1, stage: fault.stage, signal: fault.signal, reason: fault.reason, approach: null, attempt, credits: 0, stopped: null };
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
    if (attempt > s.maxTries) {
      stop(`${s.maxTries} tries used (${fault.reason.slice(0, 120)})`);
      continue;
    }
    const history = ofStage.map(autoOf).filter((a): a is AutoFixAttempt => Boolean(a));
    const provider = providerOf(mine, run.videoProvider);
    const approach = approachFor(fault, history, s, provider);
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
      spent += await queueFix(fault, approach, attempt, provider, s.fallbackVideo.trim());
      queued++;
    } catch (err) {
      row.approach = null;
      stop(`could not queue the fix — ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (dry) return { stage, plan, waiting: false };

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

  if (queued) await setState(runId, rounds, { state: 'working', note: stopped.length ? stopped.join(' · ') : null, spent: +spent.toFixed(2) }, run.name);
  else await setState(runId, rounds, { state: 'stopped', note: stopped.join(' · '), spent: +spent.toFixed(2) }, run.name);
  return { stage, plan, waiting: false };
}
