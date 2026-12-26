import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { networkFailed } from '../netError';
import { isCancelled, runCancellable, throwIfCancelled, watchForStop } from '../providers/cancel';
import { AllAccountsResting } from '../accounts/health';
import { classifyVendorError } from '../domain/vendorErrors';
import { db } from '../db';
import { runs, segments, clipAssets, characters, jobs, references } from '../db/schema';
import * as credits from '../db/credits';
import { clipSecondsFor, imageProviderFor, replicaImageProviderFor, videoProviderFor } from '../providers';
import { normalizeImageChoice, normalizeVideoChoice } from '../providers/catalog';
import { flowGenerationCredits } from '../providers/flowCredits';
import { getSetting } from '../settings/general';
import { getStyle } from '../domain/styles';
import { composeFramePrompt, composeAnimationPrompt, withReferenceGuide } from '../domain/compose';
import { COPIED_END_FRAME_CALLS, estimateRegen, estimateNewClip, estimateFrameRedraw, type RegenMode } from '../domain/pricing';
import { currentPriceSheet } from '../domain/priceSheet';
import { rewritePrompts } from '../planner/rewrite';
import { EXPORT_RATIOS, renderRun } from '../render/render';
import { persistRemote, save, localPath } from '../storage';
import { makeKenBurnsClip, KENBURNS_VERSION } from '../render/kenburns';
import { actionWindow, APP_ZOOM, composeReplicaMotion, cropFrameToReference, drawReplicaFrames, fitClipToShot, framingOf, zoomOutFrame, zoomWindow } from '../social/replica';
import { pullOutScale } from '../social/pullOut';
import { setFramesFor } from '../social/setFrames';
import { frameFixText } from '../social/qcMisses';
import { stillShotClip } from '../social/stillClip';
import { adRefsFor, avoidNamesFor, checkAdShotFrames, checkClip, checkFrames, checkShotFrames, qcFlags, shotReferenceFor, type ShotPlace } from '../social/clipQc';
import { withClipHistory } from '../social/clipHistory';
import { assertArenaGen } from '../social/arena';
import type { ClipPost } from '../social/templateTypes';
import { endFrameAgain, type AutoFixAttempt, type FrameQc, type FrameQcIssue, type FrameVersion } from '../social/clipQcTypes';
import { removeLetterbox } from '../render/letterbox';
import { lastShownFrame } from '../render/chain';
import { upscaleAvailable } from '../render/upscale';
import { characterPortraits } from './identity';
import type { GenLength } from '../domain/types';
import { readFile } from 'node:fs/promises';
import { removeVeoWatermark } from '../render/veoWatermark';

/**
 * Single-clip operations, driven from the editor.
 *
 * These are the escape hatch that makes the product tolerable: roughly one clip
 * in ten comes back wrong, and without a way to fix ONE clip the only remedy is
 * re-running the whole ad.
 *
 * Split in two halves on purpose:
 *
 *   enqueue*  runs inside the HTTP request. Validates, charges, writes a job,
 *             returns. Fast and safe to do in a request handler.
 *   runJob    runs on the worker. Talks to the vendor, which takes minutes with
 *             a real provider and would blow the HTTP timeout with the credits
 *             already spent.
 *
 * Two rules hold across both halves:
 *   1. Never touch the timeline. startS/endS/genLength are fixed by the audio
 *      master. A fix swaps pixels, never timing.
 *   2. Charge before generating, at vendor price × markup. If the job dies
 *      before reaching the vendor, refund; once the vendor has run we have been
 *      billed and it stands.
 */

// ── Enqueue (request side) ───────────────────────────────────────────────────

/**
 * The Flow plan credits a regeneration takes (lib/providers/flowCredits.ts):
 * its clip on Flow by model and length, its frames on Flow; none off Flow.
 * The run's models, or the other video model this take is switched to; a run
 * with no choice uses the default in force (Settings › General).
 */
export function flowCreditsOf(
  seg: { genLength: number; needsEndFrame: boolean; sceneUrl?: string | null },
  run: { imageProvider: string | null; videoProvider: string | null },
  opts: { videoProvider?: string | null; imageProvider?: string | null; frameOnly?: boolean; mode: RegenMode },
): number {
  const videoChoice = normalizeVideoChoice(opts.videoProvider ?? run.videoProvider) ?? normalizeVideoChoice(getSetting('VIDEO_PROVIDER'));
  const imageChoice = normalizeImageChoice(opts.imageProvider ?? run.imageProvider) ?? normalizeImageChoice(getSetting('IMAGE_PROVIDER'));
  const frames = opts.frameOnly || opts.mode === 'frame_and_video' ? (seg.needsEndFrame ? (seg.sceneUrl ? 1 + COPIED_END_FRAME_CALLS : 2) : 1) : 0;
  return flowGenerationCredits({ videoChoice, imageChoice, genLength: seg.genLength, video: !opts.frameOnly, frames });
}

export async function enqueueRegenerate(args: {
  segmentId: string;
  mode: RegenMode;
  framePrompt?: string;
  animationPrompt?: string;
  note?: string;
  /**
   * Redraw the starter frame and stop — no video. The frame review's "Redraw
   * frame": at that checkpoint no video exists yet, and making one is exactly
   * what the reviewer has not approved.
   */
  frameOnly?: boolean;
  /**
   * Start this shot where the shot before it ends: the last frame the viewer
   * sees of the previous clip becomes this shot's starter frame, and only the
   * video is made. Taking the frame is local and free; the price is a video.
   */
  /** Social: zoom out this drawn frame (start or end) — the frame check's fix, run only when the user asks. */
  zoomOut?: 'start' | 'end';
  continueFromPrevious?: boolean;
  /** Queued by the auto-fix (lib/queue/autoFix.ts): what it fixes and how — the shot's history for the next sweep. */
  autoFix?: AutoFixAttempt;
  /** Make this take with another video model than the run's (the auto-fix's switch after refusals, or the user's pick on a failed check). */
  videoProvider?: string | null;
  /** Draw this take's frames with another image model than the run's (the user's pick on a failed check). */
  imageProvider?: string | null;
}): Promise<{ jobId: string; credits: number }> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, args.segmentId));
  if (!seg) throw new Error('Segment not found');
  const [run] = await db.select().from(runs).where(eq(runs.id, seg.runId));
  if (!run) throw new Error('Run not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) {
    throw new Error('This shot is already being generated.');
  }
  // A QC arena run: every arm has the same number of generations per shot.
  await assertArenaGen(run.id, seg.id, seg.index);

  // "Video only" means "keep the frame". A segment whose frame failed has no
  // frame to keep, so the worker makes one anyway — and must be paid for it.
  // Priced as video-only, that frame was generated for free.
  if (args.mode === 'video_only' && !seg.frameUrl && !args.continueFromPrevious) {
    args = { ...args, mode: 'frame_and_video' };
  }

  // Taken now, before anything is charged: a shot with no clip before it is
  // refused here, not failed on the worker.
  let startFrameUrl: string | null = null;
  if (args.continueFromPrevious) {
    const [prev] = await db
      .select()
      .from(segments)
      .where(and(eq(segments.runId, seg.runId), eq(segments.index, seg.index - 1)));
    if (!prev?.videoUrl) throw new Error('There is no clip before this shot to continue from.');
    startFrameUrl = await lastShownFrame(prev.videoUrl, prev.endS - prev.startS);
    args = { ...args, mode: 'video_only', frameOnly: false };
  }

  if (args.zoomOut) args = { ...args, frameOnly: true };
  // The run's models, or the other video model this take is switched to.
  const prices = currentPriceSheet({ imageProvider: args.imageProvider ?? run.imageProvider, videoProvider: args.videoProvider ?? run.videoProvider });
  const cost = args.frameOnly
    ? estimateFrameRedraw(args.zoomOut ? false : seg.needsEndFrame, prices, Boolean(seg.sceneUrl))
    : estimateRegen(args.mode, seg.genLength as GenLength, prices, { copied: Boolean(seg.sceneUrl), needsEndFrame: seg.needsEndFrame });
  await credits.spend({
    brandId: run.brandId,
    amount: cost,
    reason: `regenerate ${seg.key}: ${args.frameOnly ? 'frame only' : args.mode}`,
    runId: run.id,
    segmentId: seg.id,
  });

  const [job] = await db
    .insert(jobs)
    .values({
      brandId: run.brandId,
      runId: run.id,
      kind: 'regenerate_segment',
      segmentId: seg.id,
      chargedCredits: cost,
      payload: {
        mode: args.mode,
        framePrompt: args.framePrompt ?? null,
        animationPrompt: args.animationPrompt ?? null,
        note: args.note ?? null,
        frameOnly: args.frameOnly ?? false,
        zoomOut: args.zoomOut ?? null,
        startFrameUrl,
        ...(args.autoFix ? { autoFix: args.autoFix } : {}),
        ...(args.videoProvider ? { videoProvider: args.videoProvider } : {}),
        ...(args.imageProvider ? { imageProvider: args.imageProvider } : {}),
        // Plan credits are not money (priced $0 above), so they are kept apart: the auto-fix's
        // "Flow credits per run" adds these up (lib/queue/autoFix.ts runFlowCredits).
        flowCredits: flowCreditsOf(seg, run, { videoProvider: args.videoProvider, imageProvider: args.imageProvider, frameOnly: args.frameOnly, mode: args.mode }),
      },
    })
    .returning({ id: jobs.id });

  // Flip the segment immediately so the editor shows work in flight without
  // waiting for the worker to pick the job up.
  await db
    .update(segments)
    .set({ state: 'queued', error: null, updatedAt: new Date() })
    .where(eq(segments.id, seg.id));

  return { jobId: job.id, credits: cost };
}

export async function enqueueCreateClip(args: {
  runId: string;
  description: string;
  genLength: GenLength;
  styleId?: string | null;
  identityFrameUrl?: string | null;
  writePrompts?: boolean;
  framePrompt?: string;
  animationPrompt?: string;
}): Promise<{ jobId: string; assetId: string; credits: number }> {
  const [run] = await db.select().from(runs).where(eq(runs.id, args.runId));
  if (!run) throw new Error('Run not found');

  const writePrompts = args.writePrompts ?? true;
  const cost = estimateNewClip(args.genLength, currentPriceSheet(run), { writePrompts });
  await credits.spend({
    brandId: run.brandId,
    amount: cost,
    reason: 'new clip',
    runId: run.id,
  });

  const [asset] = await db
    .insert(clipAssets)
    .values({
      runId: args.runId,
      label: args.description.slice(0, 60) || 'New clip',
      framePrompt: args.framePrompt ?? '',
      animationPrompt: args.animationPrompt ?? '',
      styleId: args.styleId ?? null,
      genLength: args.genLength,
      identityFrameUrl: args.identityFrameUrl ?? null,
      state: 'queued',
    })
    .returning({ id: clipAssets.id });

  const [job] = await db
    .insert(jobs)
    .values({
      brandId: run.brandId,
      runId: run.id,
      kind: 'create_clip',
      assetId: asset.id,
      chargedCredits: cost,
      payload: {
        description: args.description,
        genLength: args.genLength,
        styleId: args.styleId ?? null,
        identityFrameUrl: args.identityFrameUrl ?? null,
        writePrompts,
        framePrompt: args.framePrompt ?? null,
        animationPrompt: args.animationPrompt ?? null,
      },
    })
    .returning({ id: jobs.id });

  return { jobId: job.id, assetId: asset.id, credits: cost };
}

/**
 * Queue an export.
 *
 * Free — rendering is local ffmpeg, no vendor is involved, so nothing is
 * charged. It still goes through the worker rather than the request: a
 * two-minute ad is a minute of encoding, which is past any HTTP timeout, and a
 * deploy mid-render would otherwise lose it.
 */
export async function enqueueExport(runId: string, opts: { upscale?: boolean; ratios?: string[]; onlyRatios?: boolean } = {}): Promise<{ jobId: string }> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run) throw new Error('Run not found');
  if (!run.audioUrl) throw new Error('This run has no audio master yet.');
  if (opts.upscale && !upscaleAvailable()) {
    throw new Error('Upscaling is not installed on this machine: run npm run upscaler:setup');
  }

  const [job] = await db
    .insert(jobs)
    .values({
      brandId: run.brandId,
      runId: run.id,
      kind: 'render_export',
      chargedCredits: 0,
      // ratios: the other formats rendered after it (EXPORT_RATIOS); onlyRatios: those alone, the video's own export left as it is.
      payload: { upscale: opts.upscale === true, ratios: opts.ratios ?? [], onlyRatios: opts.onlyRatios === true },
    })
    .returning({ id: jobs.id });

  return { jobId: job.id };
}

/**
 * Point a timeline slot at a different clip. Free and synchronous — nothing is
 * generated, only a pointer moves. Timing is untouched.
 */
export async function replaceSegmentVideo(args: {
  segmentId: string;
  assetId: string;
}): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, args.segmentId));
  if (!seg) throw new Error('Segment not found');
  const [asset] = await db.select().from(clipAssets).where(eq(clipAssets.id, args.assetId));
  if (!asset) throw new Error('Clip not found');
  if (asset.runId !== seg.runId) throw new Error('Clip belongs to a different run');
  if (!asset.videoUrl) throw new Error('That clip has not finished generating');

  await db
    .update(segments)
    .set({
      videoUrl: asset.videoUrl,
      rawVideoUrl: null,
      videoHistory: withClipHistory(seg, 'clip replaced'),
      frameUrl: asset.frameUrl ?? seg.frameUrl,
      ...(asset.frameUrl && asset.frameUrl !== seg.frameUrl ? { frameHistory: withHistory(seg, 'clip replaced') } : {}),
      state: 'video_ready',
      qc: null,
      qualityFlags: [],
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(segments.id, seg.id));
  await refreshMediaCounts(seg.runId);
}

/** How many earlier frame versions a shot keeps. */
const FRAME_HISTORY_MAX = 12;

/**
 * The shot's frames as they stand, put in front of its history before they
 * are replaced — so a redraw, zoom or crop that came out worse can be undone
 * (a good end frame was lost to a later zoom and had to be dug out of disk).
 */
function withHistory(
  seg: { frameUrl: string | null; endFrameUrl: string | null; frameQc: FrameQc | null; frameHistory: FrameVersion[] | null },
  replacedBy: string,
): FrameVersion[] {
  const history = seg.frameHistory ?? [];
  if (!seg.frameUrl) return history;
  const now: FrameVersion = { frameUrl: seg.frameUrl, endFrameUrl: seg.endFrameUrl, frameQc: seg.frameQc ?? null, at: new Date().toISOString(), replacedBy };
  return [now, ...history].slice(0, FRAME_HISTORY_MAX);
}

/**
 * Put an earlier version of a shot's frames back (its index in the history,
 * newest first). The frames it replaces go into the history in turn, so a
 * restore can itself be undone. Free and immediate: nothing is drawn.
 */
export async function restoreFrames(segmentId: string, index: number): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) throw new Error('This shot is being generated.');
  const history = seg.frameHistory ?? [];
  const version = history[index];
  if (!version) throw new Error('That version is no longer kept.');
  const rest = { ...seg, frameHistory: history.filter((_, i) => i !== index) };
  await db
    .update(segments)
    .set({
      frameUrl: version.frameUrl,
      endFrameUrl: version.endFrameUrl,
      frameQc: version.frameQc,
      frameHistory: withHistory(rest, 'restore'),
      updatedAt: new Date(),
    })
    .where(eq(segments.id, seg.id));
}

/** A re-timing's knots when they are sound (rising, inside the clip, at most 64), else undefined. */
function cleanWarp(warp: unknown, rawSeconds: number): [number, number][] | undefined {
  if (!Array.isArray(warp) || warp.length < 2 || warp.length > 64) return undefined;
  const out: [number, number][] = [];
  for (const p of warp) {
    if (!Array.isArray(p) || p.length !== 2) return undefined;
    const [o, s] = p.map(Number);
    const last = out[out.length - 1];
    if (!Number.isFinite(o) || !Number.isFinite(s) || o < 0 || o > 60 || s < 0 || s > rawSeconds + 0.01) return undefined;
    if (last && (o < last[0] || s < last[1])) return undefined;
    out.push([o, s]);
  }
  return out;
}

/** A clip edit as the form sent it, kept to what fitFilter understands and to the vendor clip's length. */
function cleanPost(post: ClipPost | null | undefined, rawSeconds: number, keep: ClipPost | null): ClipPost | null {
  if (!post) return null;
  const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined);
  const out: ClipPost = {
    fromS: num(post.fromS, 0, rawSeconds),
    toS: num(post.toS, 0, rawSeconds),
    pushIn: num(post.pushIn, 0, APP_ZOOM),
    // The reference's own path belongs to its amount (the form shows whole percents): another amount is an even push.
    pushPath: keep?.pushPath && keep.pushIn && post.pushIn && Math.abs(post.pushIn - keep.pushIn) < 0.01 ? keep.pushPath : undefined,
    fadeOutS: num(post.fadeOutS, 0, 3),
    flashInS: num(post.flashInS, 0, 1.5),
    flashOutS: num(post.flashOutS, 0, 1),
    whipInS: num(post.whipInS, 0, 1),
    whipOutS: num(post.whipOutS, 0, 1),
    interpolate: post.interpolate ? true : undefined,
    handheld: post.handheld ? true : undefined,
    // Not on the form: how the motion prompt was written, kept as it was.
    actionInWindow: keep?.actionInWindow,
    // The app's planned zoom goes with its amount: taken off by hand, the next take is planned without it.
    cameraPlan: keep?.cameraPlan === 'edit-zoom' && !post.pushIn ? undefined : keep?.cameraPlan,
    // Not on the form either: the auto-fix's re-timing (autoWindow.ts). A hand edit sends none, which drops it.
    warp: cleanWarp(post.warp, rawSeconds),
  };
  if (out.fromS === 0) delete out.fromS;
  if (out.toS != null && out.toS >= rawSeconds - 0.02) delete out.toS;
  if (out.fromS != null && out.toS != null && out.toS - out.fromS < 0.2) throw new Error('The stretch kept must be at least 0.2s.');
  for (const k of Object.keys(out) as (keyof ClipPost)[]) if (out[k] === undefined || out[k] === 0) delete out[k];
  return Object.keys(out).length ? out : null;
}

/** The reference stretch a hand-held shot takes its camera from (post.handheld), or null. */
export async function cameraFor(seg: ShotPlace & { runId: string }, post: ClipPost | null | undefined): Promise<{ referenceFile: string; referenceStartS: number } | null> {
  if (!post?.handheld) return null;
  // The shot's own stretch of the reference (a clone that skipped shots is on its own timeline).
  const ref = await shotReferenceFor(seg).catch(() => null);
  const file = ref ? localPath(ref.url) : null;
  return file && ref ? { referenceFile: file, referenceStartS: ref.startS } : null;
}

/** A copied shot's reference for its clip check: the video, and where the shot starts in it. */
async function clipReference(seg: ShotPlace & { runId: string }): Promise<{ referenceUrl: string | null; referenceStartS: number | null }> {
  const ref = await shotReferenceFor(seg).catch(() => null);
  return { referenceUrl: ref?.url ?? null, referenceStartS: ref?.startS ?? null };
}

/**
 * A clip edit — the stretch of the vendor's clip kept, a push in, a fade, a
 * smoother slow-down — cut again from the vendor's clip (rawVideoUrl). Local
 * and free: nothing is generated. `apply: false` only makes the preview.
 */
/**
 * `keepCheck`: the clip's check stays — for an edit that changes no motion and no
 * timing (the vendor's corner mark painted out of the same take, cleanFlowMark). A
 * fresh check of an unchanged motion can come out differently (shot 1 of run
 * ee33f1f6: 0.53× "too still" after passing) and send the auto-fix to remake it.
 */
export async function editClip(segmentId: string, post: ClipPost | null, apply: boolean, opts: { keepCheck?: boolean; why?: string } = {}): Promise<{ videoUrl: string }> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) throw new Error('This shot is being generated.');
  if (!seg.rawVideoUrl && seg.post?.still) throw new Error('This shot is a still made from its frame with the reference\'s own zoom and pan — there is no vendor clip to cut. Regenerate it for a real clip.');
  if (!seg.rawVideoUrl) throw new Error('This clip was made before the original was kept: regenerate it once, then it can be edited.');
  const rawSeconds = seg.generatedSeconds || seg.genLength;
  const clean = cleanPost(post, rawSeconds, seg.post);
  // A script-ad shot plays its clip in real time, cut at render to the
  // shot's length: with no edit it is the vendor's clip as it came. A copied
  // shot is always squeezed whole into the shot (fitClipToShot).
  const squeezed = Boolean(seg.sceneUrl || seg.fitToShot);
  // Script ad, no end chosen: the shot's length from the chosen start, in real time.
  if (!squeezed && clean && clean.toS == null) clean.toS = +Math.min(rawSeconds, (clean.fromS ?? 0) + (seg.endS - seg.startS)).toFixed(3);
  const videoUrl = !squeezed && !clean ? seg.rawVideoUrl : await fitClipToShot(seg.rawVideoUrl, seg.endS - seg.startS, clean, await cameraFor(seg, clean));
  if (!apply || videoUrl === seg.videoUrl) return { videoUrl };
  await db
    .update(segments)
    .set({
      videoUrl,
      post: clean,
      // The check was of the clip before the edit: checked again on request.
      ...(opts.keepCheck ? {} : { qc: null, qualityFlags: [] }),
      videoHistory: withClipHistory(seg, opts.why ?? 'clip edit'),
      updatedAt: new Date(),
    })
    .where(eq(segments.id, seg.id));
  return { videoUrl };
}

/**
 * Paint Flow's corner mark (Veo / Omni, lib/render/veoWatermark.ts) out of a shot's
 * vendor clip saved before that mark was known, then cut it again with its own
 * edit. Free; the take, its motion and its check stay.
 */
export async function cleanFlowMark(segmentId: string, model: string): Promise<{ rawVideoUrl: string; videoUrl: string } | null> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg?.rawVideoUrl) return null;
  const file = localPath(seg.rawVideoUrl);
  if (!file) return null;
  const raw = await readFile(file);
  const data = await removeVeoWatermark(raw, 'mp4', model);
  if (data === raw) throw new Error('the mark could not be painted out');
  const saved = await save({ data, ext: 'mp4', key: `flow-mark-clean|${seg.rawVideoUrl}` });
  await db.update(segments).set({ rawVideoUrl: saved.url }).where(eq(segments.id, seg.id));
  const { videoUrl } = await editClip(seg.id, (seg.post as ClipPost | null) ?? null, true, { keepCheck: true, why: 'mark painted out' });
  return { rawVideoUrl: saved.url, videoUrl };
}

/**
 * Put an earlier clip back (its index in the history, newest first), with the
 * frames and motion it was made from, so a regeneration starts from the same
 * pair. The clip it replaces joins the history. Free and immediate.
 */
export async function restoreClip(segmentId: string, index: number): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) throw new Error('This shot is being generated.');
  const history = seg.videoHistory ?? [];
  const version = history[index];
  if (!version) throw new Error('That clip is no longer kept.');
  const framesChange = Boolean(version.frameUrl && (version.frameUrl !== seg.frameUrl || version.endFrameUrl !== seg.endFrameUrl));
  await db
    .update(segments)
    .set({
      videoUrl: version.videoUrl,
      rawVideoUrl: version.rawVideoUrl,
      post: version.post,
      qc: version.qc,
      qualityFlags: version.qc ? qcFlags(version.qc) : [],
      ...(framesChange
        ? {
            frameUrl: version.frameUrl,
            endFrameUrl: version.endFrameUrl,
            needsEndFrame: Boolean(version.endFrameUrl),
            frameQc: null,
            frameHistory: withHistory(seg, 'clip restored'),
          }
        : {}),
      ...(version.motion ? { animationSubject: version.motion } : {}),
      videoHistory: withClipHistory({ ...seg, videoHistory: history.filter((_, i) => i !== index) }, 'restore'),
      state: 'video_ready',
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(segments.id, seg.id));
}

/** The clip check again, on the clip the shot has now (after an edit or a restore). Reports only. */
export async function recheckClip(segmentId: string): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg?.videoUrl || !seg.frameUrl) throw new Error('This shot has no clip to check.');
  const copied = Boolean(seg.sceneUrl || seg.fitToShot);
  const qc = await checkClip({
    shot: { runId: seg.runId, index: seg.index },
    clipUrl: seg.videoUrl,
    startS: seg.startS,
    endS: seg.endS,
    frameUrl: seg.frameUrl,
    endFrameUrl: seg.endFrameUrl,
    photos: copied ? (seg.refUrls ?? []) : (await adRefsFor(seg).catch(() => [])).filter((r) => r.role === 'product').map((r) => r.url),
    motion: seg.animationSubject || seg.animationPrompt,
    cameraFixed: Boolean(seg.cameraFixed),
    post: seg.post,
    person: seg.shotType === 'character',
    ...(copied ? await clipReference(seg) : { referenceUrl: null }),
    ad: copied ? null : { styleId: seg.styleId },
  });
  // Did not finish (and found nothing): keep the earlier check (see recheckFrames).
  if (qc?.error && !qc.issues.length) throw new Error(`The check did not finish: ${qc.error}`);
  await db.update(segments).set({ qc, qualityFlags: qc ? qcFlags(qc) : [], updatedAt: new Date() }).where(eq(segments.id, seg.id));
}

/**
 * The frame check's "Crop in" for a frame drawn too far: our own pixels
 * cropped so the product takes the reference's size and place. Local and
 * free, nothing redrawn — run at once, then checked again.
 */
export async function cropInFrame(segmentId: string, which: 'start' | 'end'): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) throw new Error('This shot is being generated.');
  const source = which === 'end' ? seg.endFrameUrl : seg.frameUrl;
  const issue = seg.frameQc?.issues.find((i) => i.kind === 'framing' && i.frame === which && i.direction === 'too_far');
  if (!source || !issue?.box || !issue.referenceBox) throw new Error('The frame check did not find this frame too far, so there is nothing to crop to.');
  const url = await cropFrameToReference(source, issue.box, issue.referenceBox);
  const next = which === 'end' ? { frameUrl: seg.frameUrl!, endFrameUrl: url } : { frameUrl: url, endFrameUrl: seg.endFrameUrl };
  const frameQc = seg.sceneUrl
    ? await checkFrames({
        shot: { runId: seg.runId, index: seg.index },
        ...next,
        sceneUrl: seg.sceneUrl,
        sceneEndUrl: seg.sceneEndUrl,
        photos: seg.refUrls ?? [],
        instruction: seg.frameSubject || seg.framePrompt,
        endInstruction: seg.endFramePrompt,
        motion: seg.animationSubject || seg.animationPrompt,
      })
    : await checkShotFrames(seg, next).catch(() => null);
  if (frameQc) {
    const after = frameQc.issues.find((i) => i.kind === 'framing' && i.frame === which);
    frameQc.fixNote = after?.direction ? `Crop in ${which} frame done; the check still finds it ${after.direction === 'too_far' ? 'too far' : 'too close'}.` : `Crop in ${which} frame: the size now matches the reference.`;
  }
  await db.update(segments).set({ ...next, frameQc, frameHistory: withHistory(seg, `crop in ${which} frame`), updatedAt: new Date() }).where(eq(segments.id, seg.id));
}

/**
 * Use the starter frame itself as the clip: a slow push across the still, no
 * video model. Free and synchronous (local ffmpeg).
 *
 * For shots where a small product is the point. The image model is given the
 * product photo and draws it right; the video model is not, and redraws it on
 * every frame — dark green bear gummies came back as translucent green cubes,
 * and a second hand appeared to hold them. However the motion is worded, the
 * video model cannot keep what it has never seen. A still keeps the frame
 * exactly as approved.
 */
export async function stillFromFrame(segmentId: string): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!seg) throw new Error('Segment not found');
  const [run] = await db.select().from(runs).where(eq(runs.id, seg.runId));
  if (!run) throw new Error('Run not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) {
    throw new Error('This shot is being generated — wait for it to finish.');
  }
  const photo = seg.frameUrl ? localPath(seg.frameUrl) : null;
  if (!photo) throw new Error('This shot has no starter frame to use.');

  const mp4 = await makeKenBurnsClip({
    imagePath: photo,
    seconds: seg.genLength,
    aspectRatio: run.aspectRatio,
    mode: 'cover',
    zoomTo: 1.05,
  });
  const saved = await save({
    data: mp4,
    ext: 'mp4',
    key: `still:${KENBURNS_VERSION}:${seg.frameUrl}:${seg.genLength}:${run.aspectRatio}`,
  });
  await db
    .update(segments)
    .set({
      videoUrl: saved.url,
      rawVideoUrl: null,
      videoHistory: withClipHistory(seg, 'still clip'),
      generatedSeconds: seg.genLength,
      state: 'video_ready',
      qc: null,
      qualityFlags: [],
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(segments.id, seg.id));
  await refreshMediaCounts(seg.runId);
}

// ── Execute (worker side) ────────────────────────────────────────────────────

/**
 * Recorded immediately BEFORE every vendor call, so the refund rule can tell a
 * job that died in our code from one that died after the vendor billed us.
 */
/** The vendor was never asked: every account busy (pace) or resting (lib/accounts/health.ts orderOrWait). */
export function notSent(err: unknown): boolean {
  if (err instanceof AllAccountsResting) return true;
  // The network failed with no answer (lib/netError.ts): not the vendor's verdict, not a try.
  if (networkFailed(err)) return true;
  // The vendor refused the account before making anything (out of credits, a spending limit): not a try.
  const m = err instanceof Error ? err.message : String(err);
  if (/spending-limit|run out of credits|out of credits|not enough credits|insufficient (credits|balance|funds)/i.test(m)) return true;
  // The model is gone from the vendor (Flow DEPRECATED_MODEL_KEY): nothing was made.
  if (/no longer offered|DEPRECATED_MODEL/i.test(m)) return true;
  return /^Every .+ account is (busy \(pace\)|resting)|^No .+ account can be used|No eligible video accounts/.test(m);
}

async function markVendorCall(jobId: string): Promise<void> {
  await db
    .update(jobs)
    .set({ vendorCalls: sql`${jobs.vendorCalls} + 1` })
    .where(eq(jobs.id, jobId));
}

/**
 * Re-count a finished run's frames and clips from its segments.
 *
 * The Images / Videos counts were written once, by the pipeline, and never
 * touched again — so a clip fixed in the editor left the run saying "8/9" and
 * "1 clip need review" on the run list forever. Only for runs that are done:
 * a run still in the pipeline owns its own counters.
 */
export async function refreshMediaCounts(runId: string): Promise<void> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId));
  if (!run || run.status !== 'ready') return;
  const rows = await db.select().from(segments).where(eq(segments.runId, runId));
  const total = rows.length;
  const frames = rows.filter((r) => r.frameUrl).length;
  const videos = rows.filter((r) => r.videoUrl).length;
  const stages = { ...((run.stages ?? {}) as Record<string, unknown>) };
  stages.images = { state: 'ready', submitted: total, ready: frames, failed: total - frames };
  stages.videos = { state: 'ready', submitted: total, ready: videos, failed: total - videos };
  await db.update(runs).set({ stages, updatedAt: new Date() }).where(eq(runs.id, runId));
}

/**
 * A shot whose regeneration was stopped goes back to what it had: its clip if
 * it has one, else its frame; with neither it waits for a regenerate.
 */
export async function restoreAfterCancel(segmentId: string): Promise<void> {
  const [s] = await db.select().from(segments).where(eq(segments.id, segmentId));
  if (!s) return;
  const state = s.videoUrl ? 'video_ready' : s.frameUrl ? 'frame_ready' : 'needs_review';
  await db
    .update(segments)
    .set({
      state,
      ...(state === 'needs_review' ? { error: 'Cancelled by user', errorCode: 'cancelled' } : {}),
      updatedAt: new Date(),
    })
    .where(eq(segments.id, segmentId));
}

/**
 * Stop a regeneration: one still queued never starts (and its credits come
 * back); one running sees it within a couple of seconds — its vendor calls
 * stop and a late result is dropped (runJob). Answers how many were stopped.
 */
export async function cancelSegmentJobs(segmentId: string): Promise<number> {
  const open = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.segmentId, segmentId), inArray(jobs.status, ['queued', 'running'])));
  for (const job of open) await cancelJob(job);
  return open.length;
}

/** Stop one queued or running job, as cancelSegmentJobs does (a queued one is refunded and its shot put back). */
export async function cancelJob(job: typeof jobs.$inferSelect): Promise<void> {
  const [moved] = await db
    .update(jobs)
    .set({ status: 'cancelled', finishedAt: new Date(), error: 'Cancelled by user' })
    .where(and(eq(jobs.id, job.id), inArray(jobs.status, ['queued', 'running'])))
    .returning({ id: jobs.id });
  if (!moved || job.status !== 'queued') return;
  if (job.segmentId) await restoreAfterCancel(job.segmentId);
  if (job.chargedCredits > 0) {
    await credits.grant({ brandId: job.brandId, amount: job.chargedCredits, reason: `refund: ${job.kind} cancelled before it started` });
  }
}

export async function runJob(jobId: string): Promise<void> {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new Error(`Job ${jobId} not found`);
  if (job.status === 'cancelled') return;

  await db
    .update(jobs)
    .set({ status: 'running', startedAt: new Date(), attempts: job.attempts + 1 })
    .where(and(eq(jobs.id, jobId), ne(jobs.status, 'cancelled')));

  // Stopping the job reaches its vendor calls (lib/providers/cancel.ts).
  const watch = watchForStop(async () => {
    const [row] = await db.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, jobId));
    return row?.status === 'cancelled';
  });

  try {
    await runCancellable(watch.signal, async () => {
      if (job.kind === 'regenerate_segment') await executeRegenerate(job);
      else if (job.kind === 'create_clip') await executeCreateClip(job);
      else if (job.kind === 'render_export') {
        const upscale = job.payload.upscale === true;
        if (job.payload.onlyRatios !== true) await renderRun(job.runId, { upscale });
        // The same video in the other formats asked for, from the same clips (lib/render/render.ts fitFor).
        const ratios = Array.isArray(job.payload.ratios) ? (job.payload.ratios as unknown[]).filter((r): r is string => typeof r === 'string' && (EXPORT_RATIOS as readonly string[]).includes(r)) : [];
        for (const aspect of ratios) await renderRun(job.runId, { upscale, aspect });
      }
      else throw new Error(`Unknown job kind "${job.kind}"`);
    });
    if (job.kind === 'regenerate_segment') await refreshMediaCounts(job.runId);

    await db
      .update(jobs)
      .set({ status: 'done', finishedAt: new Date(), error: null })
      .where(eq(jobs.id, jobId));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Every account busy or resting: the call was counted just before it, but it never left
    // this machine — nobody billed us, and it is not a try (the auto-fix and the arena count tries by it).
    if (notSent(err)) {
      await db
        .update(jobs)
        .set({ vendorCalls: sql`GREATEST(${jobs.vendorCalls} - 1, 0)`, payload: sql`${jobs.payload} || '{"notSent": true}'::jsonb` })
        .where(eq(jobs.id, jobId));
    }
    const [current] = await db.select({ vendorCalls: jobs.vendorCalls }).from(jobs).where(eq(jobs.id, jobId));

    // Stopped by the user: the job stays "cancelled", the shot keeps what it
    // had, and nothing reached a vendor => the credits come back.
    if (isCancelled(err) || watch.signal.aborted) {
      if (job.segmentId) await restoreAfterCancel(job.segmentId);
      if (job.kind === 'regenerate_segment') await refreshMediaCounts(job.runId).catch(() => {});
      if ((current?.vendorCalls ?? 0) === 0 && job.chargedCredits > 0) {
        await credits.grant({ brandId: job.brandId, amount: job.chargedCredits, reason: `refund: ${job.kind} cancelled before any vendor call` });
      }
      return;
    }

    await db
      .update(jobs)
      .set({ status: 'failed', finishedAt: new Date(), error: message })
      .where(eq(jobs.id, jobId));

    if (job.kind === 'regenerate_segment') await refreshMediaCounts(job.runId).catch(() => {});

    // Never reached the vendor => nobody billed us => give the credits back.
    if ((current?.vendorCalls ?? 0) === 0 && job.chargedCredits > 0) {
      await credits.grant({
        brandId: job.brandId,
        amount: job.chargedCredits,
        reason: `refund: ${job.kind} failed before any vendor call — ${message.slice(0, 120)}`,
      });
    }
    throw err;
  } finally {
    watch.stop();
  }
}

type Job = typeof jobs.$inferSelect;
type Segment = typeof segments.$inferSelect;

/**
 * The clip edit a NEW take of a copied (Social) shot starts from: the recipe's
 * action window (lib/social/replica.ts actionWindow) plus the effects that
 * carry over to any take (push-in, fade, interpolation). A stretch cut by hand
 * (Clip edit) belongs to the take it was cut from: carried into the next
 * prompt ("only seconds 2.0–4.7 of this clip are used") it pushed the action
 * into the middle of the new clip and cut its start off — four takes of a
 * gua sha shot missed their opening beat that way.
 */
export function postForNewTake(seg: Pick<Segment, 'post' | 'genLength' | 'startS' | 'endS' | 'shotType' | 'endFrameToVideo' | 'needsEndFrame' | 'animationSubject'>, videoProvider: string | null | undefined): ClipPost | null {
  const clip = clipSecondsFor(videoProvider ?? undefined, seg.genLength);
  const window = seg.post?.cameraPlan === 'edit-zoom' ? zoomWindow(clip, seg.endS - seg.startS) : actionWindow(clip, seg.endS - seg.startS, seg.shotType === 'character', (seg.needsEndFrame && seg.endFrameToVideo) || seg.post?.cameraPlan === 'whole-clip', seg.animationSubject);
  const out: ClipPost = { ...(window ?? {}) };
  // The plan's own camera; an app-made zoom only with the real-pace window it was planned for (not on another model).
  if (seg.post?.cameraPlan === 'whole-clip' || (seg.post?.cameraPlan === 'edit-zoom' && window)) out.cameraPlan = seg.post.cameraPlan;
  if (seg.post?.pushIn && !(seg.post.cameraPlan === 'edit-zoom' && !window)) {
    out.pushIn = seg.post.pushIn;
    if (seg.post.pushPath) out.pushPath = seg.post.pushPath;
  }
  if (seg.post?.fadeOutS) out.fadeOutS = seg.post.fadeOutS;
  if (seg.post?.flashInS) out.flashInS = seg.post.flashInS;
  if (seg.post?.flashOutS) out.flashOutS = seg.post.flashOutS;
  if (seg.post?.whipInS) out.whipInS = seg.post.whipInS;
  if (seg.post?.whipOutS) out.whipOutS = seg.post.whipOutS;
  if (seg.post?.interpolate) out.interpolate = true;
  if (seg.post?.handheld) out.handheld = true;
  // A still shot stays one (the caller drops it when the user asks for a real clip).
  if (seg.post?.still) out.still = seg.post.still;
  return Object.keys(out).length ? out : null;
}

/**
 * The action window a motion prompt written now must speak of: the one the clip will be cut
 * with. The first clip is cut with the shot's stored edit (orchestrator.ts), a later take
 * with postForNewTake — told of one and cut with the other, a slowed prompt is played at
 * real pace (lifeless), or a real-pace one is squeezed.
 */
export function promptWindow(seg: Parameters<typeof postForNewTake>[0] & Pick<Segment, 'videoUrl'>, videoProvider: string | null | undefined): ClipPost | null {
  const post = seg.videoUrl ? postForNewTake(seg, videoProvider) : seg.post;
  return post?.actionInWindow ? post : null;
}

/**
 * Subject text -> the full prompts sent to the vendor. Only the subject is ever
 * edited; the style fragment and the character's fixed description are
 * re-attached here, so no edit — human or AI — can drift the look of a shot.
 */
async function composeFor(
  seg: Segment,
  frameSubject: string,
  animationSubject: string,
  /** The video model this take is made with, when it is not the run's. */
  videoProvider?: string | null,
  /** The prompt is for a take being made now (cut with postForNewTake), not text saved for later. */
  newTake = false,
): Promise<{ framePrompt: string; animationPrompt: string }> {
  // A copied reference shot carries its whole instruction as its subject, and
  // no style: the reference frame is the look. No empty-scene guard either —
  // the reference's hands are in it.
  if (seg.sceneUrl || seg.fitToShot) {
    const [row] = await db.select({ videoProvider: runs.videoProvider }).from(runs).where(eq(runs.id, seg.runId));
    const run = { videoProvider: videoProvider ?? row?.videoProvider ?? null };
    return {
      framePrompt: frameSubject,
      animationPrompt: composeReplicaMotion({
        subject: animationSubject,
        genSeconds: clipSecondsFor(run?.videoProvider, seg.genLength),
        shotSeconds: seg.endS - seg.startS,
        cameraFixed: Boolean(seg.cameraFixed),
        hasPerson: seg.shotType === 'character',
        // The window of the NEXT take, not a stretch cut by hand from the last one.
        used: (() => {
          if (!newTake) return promptWindow(seg, run?.videoProvider);
          const next = postForNewTake({ ...seg, animationSubject }, run?.videoProvider);
          return next?.actionInWindow ? next : null;
        })(),
      }),
    };
  }
  const charDesc = seg.characterKey
    ? (
        await db
          .select({ description: characters.description })
          .from(characters)
          .where(and(eq(characters.runId, seg.runId), eq(characters.key, seg.characterKey)))
      )[0]?.description
    : null;
  return {
    framePrompt: composeFramePrompt({
      subject: frameSubject,
      characterDescription: charDesc,
      styleId: seg.styleId,
    }),
    animationPrompt: composeAnimationPrompt({
      subject: animationSubject,
      styleId: seg.styleId,
      hasPerson: Boolean(seg.characterKey) || seg.shotType === 'character',
      shotSeconds: seg.endS - seg.startS,
    }),
  };
}

/**
 * Save edited prompts without generating anything. Free. What the frame review
 * uses to fix the motion of a shot before its video is made — the animation
 * prompt is only read when the video is generated, so an edit here costs
 * nothing and takes effect on approval.
 */
export async function updateSegmentPrompts(args: {
  segmentId: string;
  frameSubject?: string;
  animationSubject?: string;
}): Promise<Segment> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, args.segmentId));
  if (!seg) throw new Error('Segment not found');
  if (['queued', 'frame_working', 'video_working'].includes(seg.state)) {
    throw new Error('This shot is being generated — wait for it to finish before editing.');
  }
  const frameSubject = (args.frameSubject ?? (seg.frameSubject || seg.framePrompt)).trim();
  const animationSubject = (args.animationSubject ?? (seg.animationSubject || seg.animationPrompt)).trim();
  if (!frameSubject || !animationSubject) throw new Error('A prompt cannot be empty.');

  const composed = await composeFor(seg, frameSubject, animationSubject);
  const [updated] = await db
    .update(segments)
    .set({ frameSubject, animationSubject, ...composed, updatedAt: new Date() })
    .where(eq(segments.id, seg.id))
    .returning();
  return updated;
}

/**
 * The run's video model was switched: its copied shots without a clip yet were planned for the
 * old one's clip length ("played 2× faster", 8 s of Veo). Their length, window and motion
 * prompt are worked out again for the new one. Free; the words of the shot stay as they are.
 */
export async function refitForModel(runId: string, before: string | null, after: string | null): Promise<number> {
  const { clipLengthFor, makesAnyLength } = await import('../social/modelFit');
  const rows = await db.select().from(segments).where(eq(segments.runId, runId));
  let changed = 0;
  for (const seg of rows) {
    if (!(seg.sceneUrl || seg.fitToShot) || seg.videoUrl || seg.post?.still || ['queued', 'video_working'].includes(seg.state)) continue;
    const seconds = seg.endS - seg.startS;
    const genLength = (makesAnyLength(before) || makesAnyLength(after) ? clipLengthFor(seconds, after) : seg.genLength) as GenLength;
    const next = { ...seg, genLength };
    // A window that fits the new clip is right for any model; one cut by hand stays.
    const p = seg.post;
    const keep = p?.toS != null ? p.toS <= clipSecondsFor(after, genLength) + 0.05 : Boolean(p?.fromS);
    if (!keep) next.post = postForNewTake(next, after);
    const { animationPrompt } = await composeFor(next, seg.frameSubject || seg.framePrompt, seg.animationSubject || seg.animationPrompt, after);
    if (animationPrompt === seg.animationPrompt && genLength === seg.genLength && JSON.stringify(next.post) === JSON.stringify(seg.post)) continue;
    await db.update(segments).set({ genLength, post: next.post, animationPrompt, updatedAt: new Date() }).where(eq(segments.id, seg.id));
    changed++;
  }
  return changed;
}

/**
 * What a zoom-out did, in words, from the product's width before and after
 * (the frame check's boxes) — so the page says "barely changed" rather than
 * showing the same button as if nothing had been pressed.
 */
function zoomEffect(before: FrameQcIssue | undefined, after: FrameQcIssue | undefined, frame: 'start' | 'end'): string | null {
  // The product's size as a viewer reads it: how wide, and where the hem ends.
  const size = (b?: { x0: number; x1: number; y1: number } | null) =>
    b ? `${Math.round((b.x1 - b.x0) * 100)}% wide, hem at ${Math.round(b.y1 * 100)}% down` : null;
  const was = size(before?.box);
  const goal = size(before?.referenceBox);
  const name = `${frame} frame`;
  if (!after || after.direction == null) return `Zoom out ${name}: the size now matches the reference${goal ? ` (${goal})` : ''}.`;
  const now = size(after.box);
  const nums = was && now ? ` (before: ${was}; now: ${now}; reference: ${goal ?? '?'})` : '';
  if (after.direction === 'too_far') return `Zoom out ${name} went past the reference — the product is now smaller${nums}.`;
  const shrank = before?.box && after.box ? after.box.x1 - after.box.x0 < before.box.x1 - before.box.x0 - 0.03 : true;
  return shrank ? `Zoom out ${name}: closer to the reference, still a little too close${nums}.` : `Zoom out ${name} barely changed the size${nums}.`;
}

async function executeRegenerate(job: Job): Promise<void> {
  const [seg] = await db.select().from(segments).where(eq(segments.id, job.segmentId!));
  if (!seg) throw new Error('Segment not found');
  const [runRow] = await db.select().from(runs).where(eq(runs.id, seg.runId));
  if (!runRow) throw new Error('Run not found');
  // A take moved to another model (the auto-fix after refusals, or the user's pick on a
  // failed check): that model for this job only; the run keeps its own.
  const pick = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const run = {
    ...runRow,
    videoProvider: pick(job.payload.videoProvider) ?? runRow.videoProvider,
    imageProvider: pick(job.payload.imageProvider) ?? runRow.imageProvider,
  };

  const mode = job.payload.mode as RegenMode;
  const frameOnly = job.payload.frameOnly === true;
  const genLength = seg.genLength as GenLength;

  // The frame check's "Zoom out", asked for by the user: that one picture,
  // stepped back, then checked again. Nothing else changes.
  const zoomOut = job.payload.zoomOut === 'start' || job.payload.zoomOut === 'end' ? job.payload.zoomOut : null;
  if (zoomOut) {
    const source = zoomOut === 'end' ? seg.endFrameUrl : seg.frameUrl;
    const settled = seg.videoUrl ? ('video_ready' as const) : ('frame_ready' as const);
    try {
      if (!source || !seg.sceneUrl) throw new Error('This shot has no drawn frame to zoom out.');
      await db.update(segments).set({ state: 'frame_working', error: null, updatedAt: new Date() }).where(eq(segments.id, seg.id));
      await markVendorCall(job.id);
      const flagged = seg.frameQc?.issues.find((i) => i.kind === 'framing' && i.frame === zoomOut);
      const url = await zoomOutFrame({
        url: source,
        framing: framingOf(zoomOut === 'end' ? seg.endFramePrompt : seg.framePrompt),
        target: flagged?.referenceBox ?? null,
        box: flagged?.box ?? null,
        scene: zoomOut === 'end' ? seg.sceneEndUrl : seg.sceneUrl,
        photos: seg.refUrls ?? [],
        image: replicaImageProviderFor(run.imageProvider),
        aspectRatio: run.aspectRatio,
      });
      const next = zoomOut === 'end' ? { frameUrl: seg.frameUrl!, endFrameUrl: url } : { frameUrl: url, endFrameUrl: seg.endFrameUrl };
      const frameQc = await checkFrames({
        shot: { runId: seg.runId, index: seg.index },
        ...next,
        sceneUrl: seg.sceneUrl,
        sceneEndUrl: seg.sceneEndUrl,
        photos: seg.refUrls ?? [],
        instruction: seg.frameSubject || seg.framePrompt,
        endInstruction: seg.endFramePrompt,
        motion: seg.animationSubject || seg.animationPrompt,
      });
      frameQc.fixNote = zoomEffect(flagged, frameQc.issues.find((i) => i.kind === 'framing' && i.frame === zoomOut), zoomOut);
      await db
        .update(segments)
        .set({ ...next, frameQc, frameHistory: withHistory(seg, `zoom out ${zoomOut} frame`), state: settled, attempts: seg.attempts + 1, updatedAt: new Date() })
        .where(eq(segments.id, seg.id));
    } catch (err) {
      await db
        .update(segments)
        .set({ state: settled, error: err instanceof Error ? err.message : String(err), updatedAt: new Date() })
        .where(eq(segments.id, seg.id));
      throw err;
    }
    return;
  }

  // Only ever edit the SUBJECT. The style fragment is re-appended by compose(),
  // so a human edit or an AI rewrite cannot corrupt the look of the shot.
  let frameSubject = seg.frameSubject || seg.framePrompt;
  let animationSubject = seg.animationSubject || seg.animationPrompt;

  if (mode === 'edit_prompts') {
    frameSubject = String(job.payload.framePrompt ?? frameSubject).trim();
    animationSubject = String(job.payload.animationPrompt ?? animationSubject).trim();
  } else if (mode === 'fix_with_ai') {
    await markVendorCall(job.id);
    const rewritten = await rewritePrompts({
      framePrompt: frameSubject,
      animationPrompt: animationSubject,
      complaint: String(job.payload.note ?? 'The clip does not look right.'),
      styleId: seg.styleId,
    });
    frameSubject = rewritten.framePrompt;
    animationSubject = rewritten.animationPrompt;
  }

  const { framePrompt, animationPrompt } = await composeFor(seg, frameSubject, animationSubject, run.videoProvider, true);

  await db
    .update(segments)
    .set({
      state: mode === 'video_only' && !frameOnly ? 'video_working' : 'frame_working',
      // Asking to regenerate a pack shot means asking for a generated one: it
      // stops being the uploaded photograph, and starts being billable again.
      mediaSource: 'generated',
      frameSubject,
      animationSubject,
      framePrompt,
      animationPrompt,
      error: null,
      updatedAt: new Date(),
    })
    .where(eq(segments.id, seg.id));

  // This run's own models if it picked them in the wizard (runs.imageProvider,
  // runs.videoProvider); the environment's otherwise.
  const image = imageProviderFor(run.imageProvider);
  const video = videoProviderFor(run.videoProvider);
  const style = getStyle(seg.styleId);

  try {
    // "Video only" keeps the starter frame. That rung exists because most bad
    // clips are bad ANIMATION over a perfectly good frame — re-rolling just the
    // video is cheaper and likelier to work than starting over.
    let frameUrl = seg.frameUrl;
    let endFrameUrl = seg.endFrameUrl;
    const chained = typeof job.payload.startFrameUrl === 'string' ? job.payload.startFrameUrl : null;
    if (chained) {
      // Continued from the previous clip. A copied shot keeps its end frame —
      // drawn from the reference, it is where the motion must land. Any other
      // end frame was drawn from the old start frame, so it goes with it.
      frameUrl = chained;
      if (!seg.sceneUrl) endFrameUrl = null;
    } else if (seg.sceneUrl && (frameOnly || mode !== 'video_only' || !frameUrl)) {
      // The person standing in for the reference's (drawn now if the run has none yet).
      const talentUrl = seg.characterKey
        ? ((await characterPortraits(run, image, () => markVendorCall(job.id))).get(seg.characterKey) ?? null)
        : null;
      // The frame of a shot filmed in the same place: a redrawn shot keeps the backdrop of the shots around it.
      const setUrls = await setFramesFor(seg).catch(() => [] as string[]);
      // What the user marked wrong on the frame before (boxed or not), said to the image model as a fix list.
      const fix = await frameFixText(seg.runId, seg.index).catch(() => null);
      const withFix = (p: string) => (fix ? `${p}\n\n${fix}` : p);
      ({ frameUrl, endFrameUrl } = await drawReplicaFrames({
        shot: {
          ...seg,
          sceneUrl: seg.sceneUrl,
          framePrompt: withFix(framePrompt),
          endFramePrompt: seg.endFramePrompt ? withFix(seg.endFramePrompt) : null,
          talentUrl,
          setUrls,
          pullOut: await pullOutScale(seg).catch(() => null),
        },
        image: replicaImageProviderFor(run.imageProvider),
        aspectRatio: run.aspectRatio,
        beforeCall: () => markVendorCall(job.id),
      }));
      const frameQc = await checkFrames({
        shot: { runId: seg.runId, index: seg.index },
        frameUrl,
        sceneUrl: seg.sceneUrl,
        endFrameUrl,
        sceneEndUrl: seg.sceneEndUrl,
        photos: seg.refUrls ?? [],
        instruction: frameSubject,
        endInstruction: seg.endFramePrompt,
        motion: animationSubject,
        talentUrl,
        setUrls,
      });
      const again = endFrameAgain(seg.frameQc, frameQc, endFrameUrl);
      if (again.endFrameToVideo) seg.endFrameToVideo = true;
      await db
        .update(segments)
        .set({
          frameUrl,
          endFrameUrl,
          ...again,
          frameHistory: withHistory(seg, 'redraw'),
          state: frameOnly ? 'frame_ready' : 'video_working',
          ...(frameOnly ? { attempts: seg.attempts + 1, qualityFlags: [], error: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(segments.id, seg.id));
      if (frameOnly) return;
    } else if (frameOnly || mode !== 'video_only' || !frameUrl) {
      const continuity = seg.continuityRef
        ? await db
            .select({ frameUrl: segments.frameUrl })
            .from(segments)
            .where(and(eq(segments.runId, seg.runId), eq(segments.key, seg.continuityRef)))
        : [];
      // The same references, in the same order, as the pipeline's first draw
      // (orchestrator.ts). This used to pass only the continuity frame, so a
      // regenerated product shot drew the pack from memory — wrong label, wrong
      // gummy colour — and a character's face drifted from the rest of the ad.
      const setFrame = seg.setRef
        ? (
            await db
              .select({ frameUrl: segments.frameUrl })
              .from(segments)
              .where(and(eq(segments.runId, seg.runId), eq(segments.key, seg.setRef)))
          )[0]?.frameUrl
        : null;
      const runRefs = run.referenceIds.length
        ? await db.select().from(references).where(inArray(references.id, run.referenceIds))
        : [];
      // Same identity mechanism as the pipeline: the character's portrait, drawn
      // now if this run never had one; the previous frame only as a fallback.
      const portrait = seg.characterKey
        ? (await characterPortraits(run, image, () => markVendorCall(job.id))).get(seg.characterKey)
        : undefined;
      const refs = [
        ...(seg.refUrls?.length
          ? seg.refUrls.map((url) => ({ url, role: 'product' as const }))
          : seg.productInShot
            ? runRefs.filter((r) => r.kind === 'product').map((r) => ({ url: r.url, role: 'product' as const }))
            : []),
        ...(setFrame ? [{ url: setFrame, role: 'set' as const }] : []),
        ...(seg.characterKey
          ? runRefs.filter((r) => r.kind === 'character').map((r) => ({ url: r.url, role: 'character' as const }))
          : []),
        ...(portrait ? [{ url: portrait, role: 'character' as const }] : []),
        ...(!portrait && continuity[0]?.frameUrl
          ? [{ url: continuity[0].frameUrl, role: 'continuity' as const }]
          : []),
      ].slice(0, 3);

      await markVendorCall(job.id);
      const img = await image.generate({
        prompt: withReferenceGuide(framePrompt, refs.map((r) => r.role)),
        negative: style?.negative,
        aspectRatio: run.aspectRatio,
        referenceUrls: refs.map((r) => r.url),
      });
      // A result that arrives after a stop is dropped, not saved.
      throwIfCancelled();
      // Onto our disk: ffmpeg cannot read https and the vendor's copy expires.
      frameUrl = await removeLetterbox(await persistRemote(img.imageUrl, 'jpg'));

      // The end frame belongs to the start frame it was drawn from. Keeping the
      // old one after a redraw made the clip morph toward a composition that
      // no longer existed — so it is redrawn from the new frame, as the
      // pipeline does, or dropped when this shot never needed one.
      endFrameUrl = null;
      if (seg.needsEndFrame) {
        await markVendorCall(job.id);
        const end = await image.generate({
          prompt: `${framePrompt}. Final composition of the shot.`,
          negative: style?.negative,
          aspectRatio: run.aspectRatio,
          referenceUrls: [frameUrl],
        });
        // A result that arrives after a stop is dropped, not saved.
        throwIfCancelled();
        endFrameUrl = await removeLetterbox(await persistRemote(end.imageUrl, 'jpg'));
      }
      const frameQc = !frameUrl
        ? null
        : seg.fitToShot
          ? await checkShotFrames({ ...seg, framePrompt, frameSubject, animationSubject }, { frameUrl, endFrameUrl }).catch(() => null)
          : await checkAdShotFrames({ ...seg, framePrompt, frameSubject, animationSubject }, { frameUrl, endFrameUrl }).catch(() => null);

      await db
        .update(segments)
        .set({
          frameUrl,
          endFrameUrl,
          frameQc,
          frameHistory: withHistory(seg, 'redraw'),
          state: frameOnly ? 'frame_ready' : 'video_working',
          ...(frameOnly
            ? { attempts: seg.attempts + 1, qualityFlags: [], error: null }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(segments.id, seg.id));
      if (frameOnly) return;
    }

    const copied = Boolean(seg.sceneUrl || seg.fitToShot);
    // A new take is cut by the recipe's window, never by a hand-cut stretch of the old take.
    const nextPost = copied ? postForNewTake(seg, run.videoProvider) : null;
    // A still shot is made again as a still only by the auto-fix (after a redrawn frame);
    // a regeneration someone asks for — the user in the editor, the QC agent — is a real clip.
    if (nextPost?.still && !job.payload.autoFix) delete nextPost.still;
    const make = async () => {
      if (nextPost?.still) {
        // No vendor call: a job that never reached one costs nothing (the refund rule).
        return { videoUrl: await stillShotClip(frameUrl!, seg.endS - seg.startS, run.aspectRatio, nextPost), rawVideoUrl: null, durationS: seg.endS - seg.startS };
      }
      await markVendorCall(job.id);
      const vid = await video.generate({
        startFrameUrl: frameUrl!,
        // An end frame drawn only to check the shot is not sent (segments.endFrameToVideo).
        endFrameUrl: seg.endFrameToVideo ? endFrameUrl : null,
        prompt: animationPrompt,
        lengthS: genLength,
        aspectRatio: run.aspectRatio,
        cameraFixed: copied ? Boolean(seg.cameraFixed) : style?.camera === 'locked',
        avoidNames: copied ? await avoidNamesFor(run.id).catch(() => []) : [],
      });
      // A result that arrives after a stop is dropped, not saved.
      throwIfCancelled();
      const fetched = await persistRemote(vid.videoUrl, 'mp4');
      return { videoUrl: copied ? await fitClipToShot(fetched, seg.endS - seg.startS, nextPost, await cameraFor(seg, nextPost)) : fetched, rawVideoUrl: fetched, durationS: vid.durationS };
    };
    const clip = await make();
    // A copied (Social) shot is checked (lib/social/clipQc.ts); it only reports.
    // A script-ad shot is checked against its own frame and motion.
    const qc = await checkClip({
      shot: { runId: seg.runId, index: seg.index },
      clipUrl: clip.videoUrl,
      startS: seg.startS,
      endS: seg.endS,
      frameUrl: frameUrl!,
      endFrameUrl,
      photos: copied ? (seg.refUrls ?? []) : (await adRefsFor(seg).catch(() => [])).filter((r) => r.role === 'product').map((r) => r.url),
      motion: seg.animationSubject || animationPrompt,
      cameraFixed: Boolean(seg.cameraFixed),
      post: seg.post,
      person: seg.shotType === 'character',
      ...(copied ? await clipReference(seg) : { referenceUrl: null }),
      ad: copied ? null : { styleId: seg.styleId },
    });
    const made = { ...clip, qc };

    await db
      .update(segments)
      .set({
        // A chained frame is saved with the clip it made, not before: a stopped
        // or failed job leaves the shot's frame and clip as a pair.
        ...(chained ? { frameUrl, endFrameUrl, frameHistory: withHistory(seg, 'continued from the clip before') } : {}),
        videoUrl: made.videoUrl,
        rawVideoUrl: made.rawVideoUrl,
        videoHistory: withClipHistory(seg, 'regenerate'),
        // A script-ad clip's edit was cut for the clip it replaces; a copied
        // shot gets the recipe's window (plus carried-over effects) it was cut with.
        post: copied ? nextPost : null,
        generatedSeconds: made.durationS,
        state: 'video_ready',
        qc: made.qc,
        qualityFlags: made.qc ? qcFlags(made.qc) : [],
        attempts: seg.attempts + 1,
        error: null,
        updatedAt: new Date(),
      })
      .where(eq(segments.id, seg.id));
  } catch (err) {
    await db
      .update(segments)
      .set({
        state: 'needs_review',
        attempts: seg.attempts + 1,
        qualityFlags: ['generation_failed'],
        error: err instanceof Error ? err.message : String(err),
        errorCode: classifyVendorError(err instanceof Error ? err.message : String(err)).code,
        updatedAt: new Date(),
      })
      .where(eq(segments.id, seg.id));
    throw err;
  }
}

async function executeCreateClip(job: Job): Promise<void> {
  const [asset] = await db.select().from(clipAssets).where(eq(clipAssets.id, job.assetId!));
  if (!asset) throw new Error('Clip asset not found');
  const [run] = await db.select().from(runs).where(eq(runs.id, job.runId));
  if (!run) throw new Error('Run not found');

  const styleId = (job.payload.styleId as string | null) ?? null;
  const writePrompts = job.payload.writePrompts !== false;
  const description = String(job.payload.description ?? '');

  let frameSubject = String(job.payload.framePrompt ?? '').trim();
  let animationSubject = String(job.payload.animationPrompt ?? '').trim();

  if (writePrompts) {
    await markVendorCall(job.id);
    const written = await rewritePrompts({
      framePrompt: description,
      animationPrompt: '',
      complaint: 'Turn this description into a frame prompt and an animation prompt.',
      styleId,
    });
    frameSubject = written.framePrompt;
    animationSubject = written.animationPrompt;
  }

  // Same composition path as the batch pipeline, so a hand-made clip and a
  // planned one are built from prompts of exactly the same shape.
  const framePrompt = composeFramePrompt({ subject: frameSubject, styleId });
  const animationPrompt = composeAnimationPrompt({ subject: animationSubject, styleId });

  await db
    .update(clipAssets)
    .set({ framePrompt, animationPrompt, state: 'working' })
    .where(eq(clipAssets.id, asset.id));

  // This run's own models if it picked them in the wizard (runs.imageProvider,
  // runs.videoProvider); the environment's otherwise.
  const image = imageProviderFor(run.imageProvider);
  const video = videoProviderFor(run.videoProvider);
  const style = styleId ? getStyle(styleId) : undefined;

  try {
    await markVendorCall(job.id);
    const img = await image.generate({
      prompt: framePrompt,
      negative: style?.negative,
      aspectRatio: run.aspectRatio,
      referenceUrls: asset.identityFrameUrl ? [asset.identityFrameUrl] : [],
    });
    // A result that arrives after a stop is dropped, not saved.
    throwIfCancelled();

    const assetFrameUrl = await removeLetterbox(await persistRemote(img.imageUrl, 'jpg'));

    await markVendorCall(job.id);
    const vid = await video.generate({
      startFrameUrl: assetFrameUrl,
      prompt: animationPrompt,
      lengthS: asset.genLength as GenLength,
      aspectRatio: run.aspectRatio,
      cameraFixed: (styleId ? getStyle(styleId) : undefined)?.camera === 'locked',
    });
    // A result that arrives after a stop is dropped, not saved.
    throwIfCancelled();

    await db
      .update(clipAssets)
      .set({
        frameUrl: assetFrameUrl,
        videoUrl: await persistRemote(vid.videoUrl, 'mp4'),
        state: 'ready',
        error: null,
      })
      .where(eq(clipAssets.id, asset.id));
  } catch (err) {
    await db
      .update(clipAssets)
      .set({ state: 'failed', error: err instanceof Error ? err.message : String(err) })
      .where(eq(clipAssets.id, asset.id));
    throw err;
  }
}
