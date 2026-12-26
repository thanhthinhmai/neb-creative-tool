import { carryTargets } from '../channels/targets';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { characters, runs, segments, socialProjects, socialTemplates } from '../db/schema';
import * as credits from '../db/credits';
import { composeAnimationPrompt, composeFramePrompt } from '../domain/compose';
import { actionWindow, composeReplicaMotion, endFrameLeads, shotWindow } from './replica';
import { clipSecondsFor } from '../providers';
import { framingOfFrames } from './analyze';
import { socialPipeline } from './pipeline';
import { clipLengthFor } from './modelFit';
import type { OverlayStyle } from '../domain/captions';
import { currentPriceSheet, type ModelChoices } from '../domain/priceSheet';
import { COPIED_END_FRAME_CALLS } from '../domain/pricing';
import { RUN_STAGES, type GenLength } from '../domain/types';
import { run as ffmpeg, frameSize } from '../render/ffmpeg';
import { localPath, save } from '../storage';
import { transcribeRunSound } from '../providers/transcribe';
import { defaultVoiceFor, speakLines } from '../voice/speak';
import { bedSourceFor } from '../voice/bed';
import { isNoVoice } from '../domain/voices';
import type { PlacedLine, VoiceLine } from '../voice/lines';
import type { ClonePlan, ReferenceAnalysis, ShotSpecT, SocialPhoto } from './schema';
import type { ShotMust } from './clipQcTypes';
import { modelChoiceProblem, normalizeImageChoice, normalizeVideoChoice } from '../providers/catalog';
import { templateFrameInstruction, withState } from './templateFrame';
import type { DetectedShot } from './video';
import type { ClipPost } from './templateTypes';
import type { CleanFrames, TextLook, TextTimes } from './onScreenText';
import { STROKE } from './onScreenText';
import { readAutoFixSettings } from '../settings/autoFix';
import { EXTRA_SCENE_SECONDS, referenceTrackArgs, retimeLines, spansFor, type Span } from './timeline';
export { referenceTrackArgs } from './timeline';
import { stampCreator } from '../library/creator';
import { talentFor } from './talent';

/**
 * A Social plan becomes an ordinary run — the editor, speed and export all
 * work on it unchanged. What differs is where the timing comes from: the
 * reference video's cuts, not a voiceover. So this writes everything the
 * voiceover and planning stages would have, and hands the run to the worker
 * straight into the Images stage, stopping at the frame review.
 */

const CARD_COLOUR = '0x111111';

export interface StoredPlan extends ClonePlan {
  /** Shots the user removed in the UI. */
  skipped?: number[];
  /** Indexes into extraScenes the user chose to include. */
  includedExtras?: number[];
}

type Spec = ShotSpecT;

const generated = (m: Spec['method']) => m === 'ai' || m === 'replicate';

/**
 * The overlay of a shot, in the social caption look. Where the plan still has
 * the reference's own placement, its measured centre and letter height are
 * used; a placement changed on the plan page uses the coarse value instead.
 */

/**
 * The person in our copied shots that show a face. The copy route recreates
 * the reference frame, person included, and a clone of an Oodie try-on ad came
 * back with the creator's own face, hair and tattoos in all 13 frames — a real
 * person in our ad. A portrait of our own talent is drawn once per run
 * (lib/queue/identity.ts) and each frame puts them in the reference's pose
 * (replica.ts talentInstruction). Who they are is read from the reference's
 * person (lib/social/talent.ts) unless the user wrote it.
 */
export const TALENT_KEY = 'talent';
export { DEFAULT_TALENT } from './talent';

/** The frame's format in words for a picture prompt. */
export function formatWords(aspect: string): string {
  return aspect === '1:1' ? 'square 1:1' : aspect === '16:9' ? 'horizontal 16:9' : 'vertical 9:16';
}

/** The overlay look and timing OCR measured on the reference shot, as OverlayStyle fields. */
function measuredLook(info?: unknown): Partial<OverlayStyle> {
  const m = (info ?? {}) as TextLook & TextTimes;
  return {
    ...(m.textColour ? { colour: m.textColour } : {}),
    // White letters in a black outline are the bold look, not the social one with a blurred edge.
    ...(m.textOutline === STROKE ? { emphasis: 'strong' as const } : m.textOutline ? { outline: m.textOutline } : {}),
    ...(m.textPlate ? { plate: m.textPlate } : {}),
    ...(m.textGlow ? { glow: m.textGlow } : {}),
    ...(m.textIn != null ? { inS: m.textIn } : {}),
    ...(m.textOut != null ? { outS: m.textOut } : {}),
    ...(m.textSplits?.length ? { splits: m.textSplits } : {}),
  };
}

export function overlayStyleFor(spec: Spec, info?: ReferenceAnalysis['shots'][number]): OverlayStyle {
  const position = spec.overlayPosition ?? 'bottom';
  const size = spec.overlaySize ?? 'medium';
  return {
    position,
    size,
    look: 'social',
    ...(info?.textY != null && info.textPosition === position ? { y: info.textY } : {}),
    ...(info?.textHeight != null && info.textSize === size ? { height: info.textHeight } : {}),
    // Measured on the reference by OCR (lib/social/onScreenText.ts): its colours and when it shows.
    ...measuredLook(info),
  };
}

/** `videoChoice`: the run's own video model (its lengths decide, lib/social/modelFit.ts). */
function genLengthFor(seconds: number, method: Spec['method'], videoChoice?: string | null): number {
  return generated(method) ? clipLengthFor(seconds, videoChoice) : Math.max(1, Math.ceil(seconds));
}

async function hasAudio(file: string): Promise<boolean> {
  try {
    await ffmpeg(['-i', file, '-map', '0:a:0', '-t', '0.1', '-f', 'null', '-']);
    return true;
  } catch {
    return false;
  }
}

async function cardFrame(aspect: string): Promise<string> {
  const { w, h } = frameSize(aspect);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-card-'));
  try {
    const png = path.join(dir, 'card.png');
    await ffmpeg(['-f', 'lavfi', '-i', `color=c=${CARD_COLOUR}:s=${w}x${h}:d=1`, '-frames:v', '1', png]);
    return (await save({ data: await readFile(png), ext: 'png', key: `social-card|${aspect}|${CARD_COLOUR}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The soundtrack, exactly `seconds` long: the reference video's own audio from
 * its start (the same video, the same sound), the user's music looped/cut with
 * a fade, or silence.
 */
async function soundtrack(
  seconds: number,
  source: 'reference' | 'music' | 'none',
  referenceUrl: string,
  musicUrl: string | null,
  /** Our timeline against the reference's: the reference's sound follows the kept shots. */
  spans: Span[] | null = null,
): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-audio-'));
  try {
    const out = path.join(dir, 'track.m4a');
    const music = source === 'music' && musicUrl ? localPath(musicUrl) : null;
    const reference = source === 'reference' ? localPath(referenceUrl) : null;
    const fadeAt = Math.max(0, seconds - 1).toFixed(2);
    const silence = ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', seconds.toFixed(3), '-c:a', 'aac', out];
    if (reference && (await hasAudio(reference))) {
      await ffmpeg(referenceTrackArgs(reference, seconds, spans, out));
    } else if (music) {
      await ffmpeg(['-stream_loop', '-1', '-i', music, '-t', seconds.toFixed(3), '-af', `afade=t=out:st=${fadeAt}:d=1`, '-c:a', 'aac', '-b:a', '192k', out]);
    } else {
      await ffmpeg(silence);
    }
    const data = await readFile(out);
    return (await save({ data, ext: 'm4a', key: `social-audio|${source}|${musicUrl ?? ''}|${seconds.toFixed(3)}|${Date.now()}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}


/**
 * The run's sound: our lines read by the chosen voice on the reference's
 * marks (audioSource 'voice'), else the soundtrack above. A voice that cannot
 * be made fails the create with its reason, rather than quietly shipping the
 * reference's voice naming another product.
 */
async function runSound(
  seconds: number,
  p: { audioSource: 'reference' | 'music' | 'none' | 'voice'; referenceVideoUrl: string; musicUrl: string | null; voiceLines: VoiceLine[] | null; voiceId: string | null; adKind: string },
  /** Our timeline against the reference's (createSocialRun); null when it is the reference's own (a template). */
  spans: Span[] | null = null,
): Promise<{ audioUrl: string; voice: { placed: PlacedLine[]; voiceId: string; words: { word: string; start: number; end: number }[] } | null }> {
  // Voice "None": nothing reads our lines — the soundtrack without a voice (silent, or the user's music).
  if (p.audioSource !== 'voice' || isNoVoice(p.voiceId)) {
    const source = p.audioSource === 'voice' ? (p.musicUrl ? 'music' : 'none') : p.audioSource;
    return { audioUrl: await soundtrack(seconds, source, p.referenceVideoUrl, p.musicUrl, spans), voice: null };
  }
  // On our timeline, none dropped: a line from a skipped shot moves to the next
  // kept one, the closing lines stay at the end (lib/social/timeline.ts).
  const lines = spans ? retimeLines(p.voiceLines ?? [], spans, seconds) : (p.voiceLines ?? []).filter((l) => l.start < seconds);
  if (!lines.some((l) => l.text.trim())) throw new Error('The sound is set to a new voiceover, but it has no lines yet — write them, or pick another sound.');
  const voiceId = p.voiceId ?? defaultVoiceFor(p.adKind);
  // UGC: the reference's music under our voice, where it has a bed and the user chose no music (lib/voice/bed.ts).
  const bed = bedSourceFor({ audioSource: p.audioSource, musicUrl: p.musicUrl, referenceVideoUrl: p.referenceVideoUrl }, spans);
  const { audioUrl, placed, words } = await speakLines({ lines, voiceId, seconds, bed });
  return { audioUrl, voice: { placed, voiceId, words } };
}

/**
 * Off (owner's rule, 2026-12-04, back to how it worked before 2026-12-01): an end frame is
 * drawn only where the analysis asks for one (useEndFrame: the product turns, a hand enters
 * or leaves; for a camera move alone only when it pulls out onto what the first frame does not
 * show, cameraPath.ts pullsOut), and a drawn end frame goes to the video model where the shot must land on it. Template shots likewise get one only where the template saved one.
 * Drawing a pair on every shot (true) is kept as a switch, not used.
 */
export function startEndFrames(): boolean {
  return false;
}

/** The shots a clone will have, in order: kept reference shots, accepted extras after theirs. */
export function clonePieces(plan: StoredPlan, detected: DetectedShot[]): { spec: Spec; seconds: number; role: 'hook' | 'body' | 'cta'; refIndex: number | null; refStart: number | null; refEnd: number | null; endToVideo: boolean }[] {
  const skipped = new Set(plan.skipped ?? []);
  const included = new Set(plan.includedExtras ?? []);
  // A copied shot gets an end frame where the analysis asks (or every shot, if startEndFrames()); endToVideo keeps the analysis's own answer.
  const pairs = startEndFrames();
  const list: { spec: Spec; seconds: number; role: 'hook' | 'body' | 'cta'; refIndex: number | null; refStart: number | null; refEnd: number | null; endToVideo: boolean }[] = [];
  for (const shot of plan.shots) {
    const ref = detected.find((d) => d.index === shot.refIndex);
    if (!ref || skipped.has(shot.refIndex)) continue;
    const spec = pairs && shot.method === 'replicate' && ref.lastFrameUrl ? { ...shot, useEndFrame: true } : shot;
    list.push({ spec, seconds: ref.endS - ref.startS, role: 'body', refIndex: shot.refIndex, refStart: ref.startS, refEnd: ref.endS, endToVideo: shot.method === 'replicate' && Boolean(shot.useEndFrame) });
    plan.extraScenes.forEach((x, i) => {
      if (included.has(i) && x.afterRefIndex === shot.refIndex) list.push({ spec: x, seconds: EXTRA_SCENE_SECONDS, role: 'body', refIndex: null, refStart: null, refEnd: null, endToVideo: false });
    });
  }
  if (list.length) list[0].role = 'hook';
  if (list.length > 1) list[list.length - 1].role = 'cta';
  return list;
}

/** Our timeline against the reference's, for a project's current plan: the voice and sound follow it. */
export function cloneSpans(plan: StoredPlan, detected: DetectedShot[]): { spans: Span[]; total: number } {
  const spans = spansFor(clonePieces(plan, detected));
  return { spans, total: spans.length ? spans[spans.length - 1].end : 0 };
}

export interface CloneEstimate {
  lines: { key: string; label: string; detail: string; credits: number }[];
  total: number;
}

/**
 * What a clone will cost, the one estimate used everywhere — the wizard shows
 * it (GET /api/social/:id/estimate) and the run holds it. The person portraits
 * drawn for a run count as frames.
 */
export function estimateClone(plan: StoredPlan, detected: DetectedShot[], models: ModelChoices = {}): CloneEstimate {
  const list = clonePieces(plan, detected);
  const prices = currentPriceSheet(models);
  const aiShots = list.filter((s) => generated(s.spec.method));
  const aiSeconds = aiShots.reduce((n, s) => n + genLengthFor(s.seconds, s.spec.method, normalizeVideoChoice(models.videoProvider)), 0);
  const copying = socialPipeline() === 'copy';
  const frameCount = aiShots.reduce((n, s) => n + (copying && s.spec.method === 'replicate' && s.spec.useEndFrame ? 1 + COPIED_END_FRAME_CALLS : 1), 0);
  const characterKey = plan.character && list.some((s) => s.spec.method === 'ai' && s.spec.hasPerson);
  const talentKey = copying && list.some((s) => s.spec.method === 'replicate' && s.spec.hasPerson);
  const copyFrames = copying ? aiShots.reduce((n, s) => n + (s.spec.method === 'replicate' ? (s.spec.useEndFrame ? 1 + COPIED_END_FRAME_CALLS : 1) : 0), 0) : 0;
  const framesUsd = copyFrames * (prices.replicaImageUsd ?? prices.imageUsd) + (frameCount - copyFrames + (characterKey ? 1 : 0) + (talentKey ? 1 : 0)) * prices.imageUsd;
  const videosUsd = aiSeconds * prices.videoUsdPerSec;
  return {
    lines: [
      { key: 'frames', label: 'Frames', detail: `${frameCount + (characterKey ? 1 : 0) + (talentKey ? 1 : 0)} frames for ${aiShots.length} shots`, credits: +(framesUsd * prices.markup).toFixed(3) },
      { key: 'videos', label: 'Videos', detail: `${aiShots.length} clips · ${aiSeconds}s generated`, credits: +(videosUsd * prices.markup).toFixed(3) },
    ],
    total: +((framesUsd + videosUsd) * prices.markup).toFixed(3),
  };
}

/** The same estimate for a template run (createRunFromTemplate): every shot copied, its own lengths. */
export function estimateTemplate(template: Pick<typeof socialTemplates.$inferSelect, 'shots'>, models: ModelChoices = {}): CloneEstimate {
  const prices = currentPriceSheet(models);
  const shots = template.shots;
  const pairs = startEndFrames();
  const frameCount = shots.reduce((n, s) => n + (pairs || s.sceneEndAt != null || s.sceneEndUrl ? 2 : 1), 0) + (shots.some((s) => s.hasPerson) ? 1 : 0);
  const videoSeconds = shots.reduce((n, s) => n + s.genLength, 0);
  const framesUsd = frameCount * (prices.replicaImageUsd ?? prices.imageUsd);
  const videosUsd = videoSeconds * prices.videoUsdPerSec;
  return {
    lines: [
      { key: 'frames', label: 'Frames', detail: `${frameCount} frames for ${shots.length} shots`, credits: +(framesUsd * prices.markup).toFixed(3) },
      { key: 'videos', label: 'Videos', detail: `${shots.length} clips · ${videoSeconds}s generated`, credits: +(videosUsd * prices.markup).toFixed(3) },
    ],
    total: +((framesUsd + videosUsd) * prices.markup).toFixed(3),
  };
}

export async function createSocialRun(
  projectId: string,
  /** The run's own image and video models (lib/providers/catalog.ts); null = the environment's. */
  models: { imageProvider?: string | null; videoProvider?: string | null } = {},
): Promise<{ runId: string }> {
  const [project] = await db.select().from(socialProjects).where(eq(socialProjects.id, projectId));
  if (!project) throw new Error('Social project not found');
  if (project.runId) return { runId: project.runId };
  const imageProvider = normalizeImageChoice(models.imageProvider);
  const videoProvider = normalizeVideoChoice(models.videoProvider);
  const modelProblem = await modelChoiceProblem(imageProvider, videoProvider);
  if (modelProblem) throw new Error(modelProblem);
  const plan = project.plan as unknown as StoredPlan | null;
  const detected = ((project.analysis as { detected?: DetectedShot[] } | null)?.detected ?? []) as DetectedShot[];
  if (!plan || !detected.length) throw new Error('Analyse the reference video first.');
  const photos = project.photos as SocialPhoto[];

  // Final shot list: kept reference shots in order, accepted extras after theirs.
  const list = clonePieces(plan, detected);
  if (!list.length) throw new Error('Every shot was removed — keep at least one.');
  const spans = spansFor(list);
  const total = list.reduce((n, s) => n + s.seconds, 0);
  const pipeline = socialPipeline();
  // Only the copy route draws end frames, and with the dearer edit model.
  const copying = pipeline === 'copy';
  const characterKey = plan.character && list.some((s) => s.spec.method === 'ai' && s.spec.hasPerson) ? 'model' : null;
  // A copied shot that shows a face gets our own person, never the reference's.
  const talentKey = copying && list.some((s) => s.spec.method === 'replicate' && s.spec.hasPerson) ? TALENT_KEY : null;
  const estimate = estimateClone(plan, detected, { imageProvider, videoProvider });

  const detected0 = detected;
  const analysis = project.analysis as unknown as ReferenceAnalysis | null;
  // The voice and sound follow our timeline (skipped shots, extra scenes).
  const { audioUrl, voice } = await runSound(total, project, spans);
  const card = list.some((s) => s.spec.method === 'text') ? await cardFrame(project.aspectRatio) : null;
  const stages = Object.fromEntries(RUN_STAGES.map((s) => [s, { state: 'waiting' }])) as Record<string, unknown>;
  stages.voiceover = { state: 'ready', submitted: 1, ready: 1 };
  stages.planning = { state: 'ready' };

  const [run] = await db
    .insert(runs)
    .values({
      brandId: project.brandId,
      name: project.name,
      script: voice ? voice.placed.map((l) => l.text).filter(Boolean).join(' ') : list.map((s) => s.spec.overlayText).filter(Boolean).join(' · ') || project.productName,
      characterStyleId: project.styleId,
      explainerOverride: project.styleId,
      voiceId: 'social',
      speed: 1,
      brief: project.brief,
      aspectRatio: project.aspectRatio,
      mode: 'review_prompts',
      referenceIds: [],
      imageProvider,
      videoProvider,
      // Handed to the worker (approved_plan, below) only once every shot is
      // written: it claims an approved_plan run at once, and the framing
      // description runs for a minute before the shots exist — the worker took
      // a run with no shots and failed it ("every starter frame failed (0 of 0)").
      status: 'draft',
      estimate,
      stages,
      audioUrl,
      voiceLines: voice?.placed ?? null,
      voiceLinesVoiceId: voice?.voiceId ?? null,
      audioSeconds: total,
      // Captions follow the voice word by word when the project asks for them.
      words: project.textMode === 'captions' && voice ? voice.words : [],
    })
    .returning({ id: runs.id });
  await creditMaker(run.id, project.id);

  try {
  // What the sound says, written down to check it fits this product: the
  // reference's own voice, or ours (did the AI voice add or drop a word?).
  // In the background — a missing permission must not stop the clone.
  if (project.audioSource === 'reference' || project.audioSource === 'voice') void transcribeRunSound(run.id);

  await credits.hold({ brandId: project.brandId, amount: estimate.total, runId: run.id, reason: 'social clone' });

  if (characterKey) {
    await db.insert(characters).values({ runId: run.id, key: characterKey, description: plan.character! });
  }
  if (talentKey) {
    const personFrames = list.flatMap((x) => {
      const r = x.spec.method === 'replicate' && x.spec.hasPerson && x.refIndex !== null ? detected0.find((d) => d.index === x.refIndex) : undefined;
      return r?.firstFrameUrl ? [r.firstFrameUrl] : [];
    });
    await db.insert(characters).values({ runId: run.id, key: talentKey, description: await talentFor(project.talent, personFrames) });
  }

  // sameSetAs names a reference shot; the set comes from the first earlier
  // segment built from it.
  const keyOfRef = new Map<number, string>();
  list.forEach((x, i) => {
    if (x.refIndex !== null && !keyOfRef.has(x.refIndex)) keyOfRef.set(x.refIndex, `shot-${i + 1}`);
  });
  const setRefFor = (spec: Spec, index: number) => {
    const key = spec.sameSetAs != null ? keyOfRef.get(spec.sameSetAs) : undefined;
    return key && Number(key.slice(5)) - 1 < index ? key : null;
  };

  // Copy route: each copied frame is drawn the way template frames are —
  // "image 1 is the photograph to recreate", its framing stated in words —
  // because told only to "keep the composition", the image model zoomed in.
  const framings = copying
    ? await framingOfFrames(
        list.flatMap((x, i) => {
          const r = x.refIndex !== null ? detected0.find((d) => d.index === x.refIndex) : undefined;
          return x.spec.method === 'replicate' && r?.firstFrameUrl
            ? [{ index: i, frameUrl: r.firstFrameUrl, endFrameUrl: x.spec.useEndFrame ? (r.lastFrameUrl ?? null) : null }]
            : [];
        }),
      ).catch(() => [] as { index: number; framing: string; endFraming: string | null }[])
    : [];

  // SOCIAL_STILL_SHOTS=on|off overrides the setting (the tests, without touching the owner's settings).
  const stillShots = process.env.SOCIAL_STILL_SHOTS ? process.env.SOCIAL_STILL_SHOTS === 'on' : readAutoFixSettings().stillShots;
  let t = 0;
  for (const [index, { spec, seconds, role, refIndex, refStart, refEnd, endToVideo }] of list.entries()) {
    const photo = spec.photoIndex !== null ? photos[spec.photoIndex] : undefined;
    const detail = spec.detailPhotoIndex !== null && spec.detailPhotoIndex !== undefined ? photos[spec.detailPhotoIndex] : undefined;
    const ref = refIndex !== null ? detected0.find((d) => d.index === refIndex) : undefined;
    const info = refIndex !== null ? analysis?.shots.find((x) => x.index === refIndex) : undefined;
    const clean = (info as { cleanFrames?: CleanFrames } | undefined)?.cleanFrames;
    const startS = +t.toFixed(3);
    const endS = +(t + seconds).toFixed(3);
    t += seconds;
    const genLength = genLengthFor(seconds, spec.method, videoProvider) as GenLength;
    const base = {
      runId: run.id,
      index,
      key: `shot-${index + 1}`,
      role,
      startS,
      endS,
      // The shot's own stretch of the reference: with shots skipped our timeline no
      // longer matches it, and the measured clip checks need the right stretch.
      refStartS: refStart,
      refEndS: refEnd,
      text: spec.overlayText || `Shot ${index + 1}`,
      styleId: project.styleId,
      genLength,
      // The reference's on-screen text only when the words on screen are it (not captions, not none).
      overlayText: project.textMode === 'onscreen' ? spec.overlayText || null : null,
      overlayStyle: project.textMode === 'onscreen' && spec.overlayText ? overlayStyleFor(spec, info) : null,
      // What the checks grade this shot against (the plan's contract); copied shots only.
      must: spec.method === 'replicate' && 'must' in spec && Array.isArray(spec.must) && spec.must.length ? (spec.must as ShotMust[]) : null,
    };

    // The reference's flash or whip at this shot's cuts (lib/social/transitions.ts), only where
    // our clone keeps that cut: the shot before / after is the reference's own neighbour.
    const prevRef = index > 0 ? list[index - 1].refIndex : null;
    const nextRef = index + 1 < list.length ? list[index + 1].refIndex : null;
    const into = ref?.cutIn && refIndex !== null && prevRef === refIndex - 1 ? ref.cutIn.into : {};
    const nextDet = refIndex !== null && nextRef === refIndex + 1 ? detected0.find((d) => d.index === nextRef) : undefined;
    const edges: ClipPost = {
      ...into,
      ...(nextDet?.cutIn?.outOf ?? {}),
      // The reference's fade to black, when its last shot ends our video too.
      ...(ref?.fadeOutS && index === list.length - 1 ? { fadeOutS: ref.fadeOutS } : {}),
    };
    // A still picture in the reference (lib/social/stillShot.ts), when Settings › QC & auto-fix › Still shots is on:
    // made from our frame with its measured zoom and pan, no video model.
    const still = stillShots && ref?.still ? ref.still : null;
    const withEdges = (post: ClipPost | null): ClipPost | null => {
      const out = Object.keys(edges).length ? { ...(post ?? {}), ...edges } : post;
      return still ? { ...(out ?? {}), still } : out;
    };

    // The reference's own amount of motion, and whether its camera moves.
    // A camera move measured in the reference (lib/social/cameraMove.ts) that the motion prompt does not name: said
    // outright, or a slow push-in comes back as a locked-off camera. Not when the analysis judged the camera still.
    const measuredCamera = () => {
      const m = ref?.camera;
      if (!m || m.kind === 'static' || info?.cameraStill) return '';
      const p = (spec.motionPrompt || '').toLowerCase().replace(/static camera/g, '');
      return /push|pull|dolly|zoom|pan|tilt|drift|track|truck|crane|orbit/.test(p) ? '' : `Camera: ${m.description.replace(/ \(measured\)$/, '')}.`;
    };
    const motionOf = () =>
      [
        info?.motionAmount === 'still' ? 'Almost nothing moves.' : info?.motionAmount === 'subtle' ? 'The movement is small and slow.' : '',
        // The measured move is said instead of the plan's "static camera", not after it.
        (measuredCamera() ? spec.motionPrompt?.replace(/\s*Camera:\s*static camera\.?\s*$/i, '') : spec.motionPrompt) || 'A very small natural movement.',
        measuredCamera(),
      ]
        .filter(Boolean)
        .join(' ');

    if (spec.method === 'replicate' && pipeline === 'prompt') {
      // Claude's picture prompt carries the scene; our photos for the shot
      // carry the product's exact look (logos, patches, lettering). A model
      // that cannot take references (a proxy) draws from the words alone.
      // Then Claude's motion prompt from that frame. No style fragment.
      const picture =
        spec.framePrompt.trim() ||
        `${spec.swap} ${plan.product ?? project.productName}. Photorealistic, ${formatWords(project.aspectRatio)}. No on-screen text.`;
      const motion = motionOf();
      const cameraFixed = info?.cameraStill ?? false;
      await db.insert(segments).values({
        ...base,
        shotType: spec.hasPerson ? 'character' : 'explainer',
        productInShot: Boolean(photo),
        refUrls: [photo?.url, detail?.url].filter((u): u is string => Boolean(u)),
        fitToShot: true,
        post: withEdges(null),
        setRef: setRefFor(spec, index),
        frameSubject: picture,
        animationSubject: motion,
        framePrompt: picture,
        cameraFixed,
        animationPrompt: composeReplicaMotion({ subject: motion, genSeconds: clipSecondsFor(videoProvider, genLength), shotSeconds: seconds, cameraFixed, hasPerson: spec.hasPerson }),
        state: 'planned',
      });
    } else if (spec.method === 'replicate' && ref?.firstFrameUrl) {
      const framing = framings.find((x) => x.index === index);
      const instruction = templateFrameInstruction(withState(spec.swap, spec.stateStart), framing?.framing || null);
      const clipSeconds = clipSecondsFor(videoProvider, genLength);
      const leads = endToVideo && endFrameLeads({ clipSeconds, shotSeconds: seconds, motion: spec.motionPrompt ?? '', hasPerson: spec.hasPerson, camera: info?.cameraStill ? null : ref.camera, productChanges: spec.productChanges });
      const window = shotWindow({ clipSeconds, shotSeconds: seconds, hasPerson: spec.hasPerson, endFrame: leads, camera: info?.cameraStill ? null : ref.camera, motion: spec.motionPrompt ?? '' });
      const endInstruction = spec.useEndFrame && ref.lastFrameUrl ? templateFrameInstruction(withState(spec.swap, spec.stateEnd), framing?.endFraming || framing?.framing || null) : null;
      // The reference's own amount of motion goes into the subject, so a redo
      // from the editor (which recomposes from the subject) keeps it.
      const motion = motionOf();
      const cameraFixed = info?.cameraStill ?? false;
      await db.insert(segments).values({
        ...base,
        shotType: spec.hasPerson ? 'character' : 'explainer',
        // Drawn with the talent's portrait in place of the reference's person.
        characterKey: spec.hasPerson ? talentKey : null,
        productInShot: true,
        refUrls: [photo?.url, detail?.url].filter((u): u is string => Boolean(u)),
        // Filmed in the same place as an earlier shot: its frame is handed in so the backdrop matches (replica.ts setUrls).
        setRef: setRefFor(spec, index),
        // The reference frames with their overlay text erased, where it was found (lib/social/onScreenText.ts).
        sceneUrl: clean?.first ?? ref.firstFrameUrl,
        sceneEndUrl: spec.useEndFrame ? (clean?.last ?? ref.lastFrameUrl ?? null) : null,
        needsEndFrame: Boolean(spec.useEndFrame && ref.lastFrameUrl),
        // Sent to the video model only where the shot must land on it (replica.ts endFrameLeads).
        endFrameToVideo: leads,
        endFramePrompt: endInstruction,
        frameSubject: instruction,
        animationSubject: motion,
        framePrompt: instruction,
        cameraFixed,
        // A very short shot keeps only the first seconds of the clip, its action asked for inside them.
        post: withEdges(window),
        animationPrompt: composeReplicaMotion({
          subject: motion,
          genSeconds: clipSecondsFor(videoProvider, genLength),
          shotSeconds: seconds,
          cameraFixed,
          hasPerson: spec.hasPerson,
          used: window?.actionInWindow ? window : null,
        }),
        state: 'planned',
      });
    } else if (spec.method === 'ai' || spec.method === 'replicate') {
      const who = spec.hasPerson && characterKey ? characterKey : null;
      await db.insert(segments).values({
        ...base,
        shotType: spec.hasPerson ? 'character' : 'explainer',
        characterKey: who,
        setRef: setRefFor(spec, index),
        productInShot: Boolean(photo),
        refUrls: [photo?.url, detail?.url].filter((u): u is string => Boolean(u)),
        frameSubject: spec.framePrompt || spec.swap,
        animationSubject: spec.motionPrompt || 'A very small natural movement.',
        framePrompt: composeFramePrompt({
          subject: spec.framePrompt || spec.swap,
          characterDescription: who ? plan.character : null,
          styleId: project.styleId,
        }),
        animationPrompt: composeAnimationPrompt({
          subject: spec.motionPrompt || 'A very small natural movement.',
          styleId: project.styleId,
          hasPerson: spec.hasPerson,
        }),
        state: 'planned',
      });
    } else {
      // A real photo, or the text card: built locally in the Videos stage.
      const frameUrl = spec.method === 'photo' && photo ? photo.url : card!;
      await db.insert(segments).values({
        ...base,
        shotType: 'explainer',
        productInShot: spec.method === 'photo',
        frameUrl,
        mediaSource: 'reference',
        photoMove: spec.photoMove ?? 'push-in',
        frameSubject: spec.method === 'photo' ? `Product photo ${spec.photoIndex}` : 'Text card',
        animationSubject: spec.photoMove ?? 'push-in',
        framePrompt: '',
        animationPrompt: '',
        state: 'frame_ready',
      });
    }
  }

  // Claimed by the worker as a plan approval: draw the frames, then stop for
  // the frame review — the voiceover and planning are already done.
  await db.update(runs).set({ status: 'approved_plan', updatedAt: new Date() }).where(eq(runs.id, run.id));
  await db
    .update(socialProjects)
    .set({ runId: run.id, status: 'created', updatedAt: new Date() })
    .where(eq(socialProjects.id, projectId));
  } catch (err) {
    await dropUnfinishedRun(run.id, project.brandId, err);
    throw err;
  }
  return { runId: run.id };
}

/**
 * A run whose creation failed part-way (a segment, a frame of the template's
 * reference, the credit hold): removed with its hold given back, so no
 * "draft" is left showing as working for ever. If it cannot be removed it is
 * marked failed — a failed run can be deleted from the list.
 */
export async function dropUnfinishedRun(runId: string, brandId: string, err: unknown): Promise<void> {
  await credits.release({ brandId, runId, reason: 'creation failed' }).catch(() => {});
  try {
    await db.delete(runs).where(eq(runs.id, runId));
  } catch {
    await db
      .update(runs)
      .set({ status: 'failed', error: 'Not created: ' + (err instanceof Error ? err.message : String(err)), finishedAt: new Date(), updatedAt: new Date() })
      .where(eq(runs.id, runId))
      .catch(() => {});
  }
}

// ── From a template ─────────────────────────────────────────────────────────

/** A still of the reference video at `atS`: the composition a template shot copies. */
export async function referenceFrame(videoUrl: string, atS: number): Promise<string> {
  const file = localPath(videoUrl);
  if (!file) throw new Error('The template\'s reference video is not on this machine.');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-tpl-'));
  try {
    const png = path.join(dir, 'f.png');
    await ffmpeg(['-ss', atS.toFixed(3), '-i', file, '-frames:v', '1', png]);
    return (await save({ data: await readFile(png), ext: 'png', key: `social-ref-frame|${videoUrl}|${atS.toFixed(3)}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * A run from a template and a product: every shot is a copied reference shot
 * (its frame redrawn from the reference video's frame with our product), with
 * the template's timing, camera lock, on-screen text and clip edit, and its
 * instructions as adapted to this product. Stops at the frame review as a
 * Social run does.
 */
export async function createRunFromTemplate(
  projectId: string,
  adapted: { product: string; shots: { index: number; view: string; endView: string | null; motion: string; overlayText: string | null }[] },
  models: { imageProvider?: string | null; videoProvider?: string | null } = {},
  /** sets: a new set per shot index, in place of the reference's (templateFrameInstruction). */
  opts: { sets?: Record<number, string> } = {},
): Promise<{ runId: string }> {
  const [project] = await db.select().from(socialProjects).where(eq(socialProjects.id, projectId));
  if (!project) throw new Error('Social project not found');
  if (project.runId) return { runId: project.runId };
  if (!project.templateId) throw new Error('This project was not made from a template.');
  const [template] = await db.select().from(socialTemplates).where(eq(socialTemplates.id, project.templateId));
  if (!template) throw new Error('Template not found');
  const imageProvider = normalizeImageChoice(models.imageProvider);
  const videoProvider = normalizeVideoChoice(models.videoProvider);
  const modelProblem = await modelChoiceProblem(imageProvider, videoProvider);
  if (modelProblem) throw new Error(modelProblem);

  // Every angle uploaded; each shot is drawn from the one or two adaptTemplate picked for it.
  const photos = (project.photos as SocialPhoto[]).map((p) => p.url);
  const shots = [...template.shots].sort((a, b) => a.index - b.index);
  const total = shots.reduce((n, s) => Math.max(n, s.endS), 0);

  const estimate = estimateTemplate(template, { imageProvider, videoProvider });

  // The project's sound: the template's, with its lines rewritten for this product (lib/social/template.ts).
  const { audioUrl, voice } = await runSound(total, { ...project, referenceVideoUrl: template.referenceVideoUrl, musicUrl: project.musicUrl ?? template.musicUrl });
  const stages = Object.fromEntries(RUN_STAGES.map((s) => [s, { state: 'waiting' }])) as Record<string, unknown>;
  stages.voiceover = { state: 'ready', submitted: 1, ready: 1 };
  stages.planning = { state: 'ready' };

  const [run] = await db
    .insert(runs)
    .values({
      brandId: project.brandId,
      name: project.name,
      script: voice ? voice.placed.map((l) => l.text).filter(Boolean).join(' ') : shots.map((s) => adapted.shots.find((a) => a.index === s.index)?.overlayText).filter(Boolean).join(' · ') || project.productName,
      characterStyleId: template.styleId,
      explainerOverride: template.styleId,
      voiceId: 'social',
      speed: 1,
      brief: project.brief,
      aspectRatio: template.aspectRatio,
      mode: 'review_prompts',
      referenceIds: [],
      imageProvider,
      videoProvider,
      // Handed to the worker only once every shot is written (below): it
      // claims an approved_plan run at once, and drew only the shots already
      // there — the first of four.
      status: 'draft',
      estimate,
      stages,
      audioUrl,
      voiceLines: voice?.placed ?? null,
      voiceLinesVoiceId: voice?.voiceId ?? null,
      audioSeconds: total,
      // Captions follow the voice word by word when the project asks for them.
      words: project.textMode === 'captions' && voice ? voice.words : [],
    })
    .returning({ id: runs.id });
  await creditMaker(run.id, project.id);

  try {
  // What the sound says, written down (as in createSocialRun).
  if (project.audioSource === 'reference' || project.audioSource === 'voice') void transcribeRunSound(run.id);

  await credits.hold({ brandId: project.brandId, amount: estimate.total, runId: run.id, reason: 'social template' });
  const templateTalent = shots.some((s) => s.hasPerson) ? TALENT_KEY : null;
  if (templateTalent) {
    const personFrames: string[] = [];
    for (const s of shots.filter((x) => x.hasPerson).slice(0, 3)) personFrames.push(s.sceneUrl || (await referenceFrame(template.referenceVideoUrl, s.sceneAt)));
    await db.insert(characters).values({ runId: run.id, key: templateTalent, description: await talentFor(project.talent, personFrames) });
  }

  // The framing adaptTemplate rewrote for this product (its part moved: chest
  // patch, not sleeve), or null to keep the template's.
  const adaptedFraming = (a: object, key: 'framing' | 'endFraming'): string | null =>
    key in a && typeof (a as Record<string, unknown>)[key] === 'string' ? ((a as Record<string, string>)[key] || null) : null;
  const shotPhotos = (a: object) => {
    const picked = ('photos' in a && Array.isArray(a.photos) ? (a.photos as number[]) : []).map((i) => photos[i]).filter(Boolean);
    return (picked.length ? picked : photos).slice(0, 2);
  };

  const pairs = startEndFrames();
  for (const [i, shot] of shots.entries()) {
    const a = adapted.shots.find((x) => x.index === shot.index) ?? shot;
    const seconds = shot.endS - shot.startS;
    const sceneUrl = shot.sceneUrl || (await referenceFrame(template.referenceVideoUrl, shot.sceneAt));
    // With startEndFrames() on, a template shot saved without an end frame takes the reference's last moment of it
    // (for checking only — the video model gets an end frame only where the template saved one).
    const endAt = shot.sceneEndAt ?? (pairs ? Math.max(shot.sceneAt + 0.05, shot.endS - 0.06) : null);
    const sceneEndUrl = shot.sceneEndUrl || (endAt != null ? await referenceFrame(template.referenceVideoUrl, endAt) : null);
    const overlayText = 'overlayText' in a ? a.overlayText : shot.overlayText;
    const endToVideo = Boolean(shot.sceneEndUrl || shot.sceneEndAt != null) && shot.endFrameToVideo !== false;
    await db.insert(segments).values({
      runId: run.id,
      index: i,
      key: `shot-${i + 1}`,
      role: i === 0 ? 'hook' : i === shots.length - 1 ? 'cta' : 'body',
      startS: shot.startS,
      endS: shot.endS,
      // A template's shots sit on its reference's timeline (one is saved only from a run that does).
      refStartS: shot.startS,
      refEndS: shot.endS,
      text: overlayText || `Shot ${i + 1}`,
      styleId: template.styleId,
      genLength: shot.genLength as GenLength,
      overlayText: project.textMode === 'onscreen' ? overlayText || null : null,
      overlayStyle: project.textMode === 'onscreen' && overlayText ? shot.overlayStyle : null,
      shotType: shot.hasPerson ? 'character' : 'explainer',
      characterKey: shot.hasPerson ? templateTalent : null,
      productInShot: true,
      refUrls: shotPhotos(a),
      sceneUrl,
      sceneEndUrl,
      needsEndFrame: Boolean(sceneEndUrl),
      // As the run the template was saved from: an end frame it only drew for checking is not sent here either.
      endFrameToVideo: endToVideo,
      must: (a as { must?: ShotMust[] }).must?.length ? (a as { must?: ShotMust[] }).must! : null,
      endFramePrompt: sceneEndUrl ? templateFrameInstruction(a.endView ?? shot.endView ?? a.view, adaptedFraming(a, 'endFraming') ?? shot.endFraming ?? adaptedFraming(a, 'framing') ?? shot.framing, opts.sets?.[shot.index]) : null,
      frameSubject: templateFrameInstruction(a.view, adaptedFraming(a, 'framing') ?? shot.framing, opts.sets?.[shot.index]),
      framePrompt: templateFrameInstruction(a.view, adaptedFraming(a, 'framing') ?? shot.framing, opts.sets?.[shot.index]),
      animationSubject: a.motion,
      animationPrompt: composeReplicaMotion({ subject: a.motion, genSeconds: clipSecondsFor(videoProvider, shot.genLength), shotSeconds: seconds, cameraFixed: shot.cameraFixed, hasPerson: shot.hasPerson, used: shot.post?.actionInWindow ? shot.post : shot.post ? null : actionWindow(clipSecondsFor(videoProvider, shot.genLength), seconds, shot.hasPerson, endToVideo, a.motion) }),
      cameraFixed: shot.cameraFixed,
      post: shot.post ?? actionWindow(clipSecondsFor(videoProvider, shot.genLength), seconds, shot.hasPerson, endToVideo, a.motion),
      state: 'planned',
    });
  }

  await db.update(runs).set({ status: 'approved_plan', updatedAt: new Date() }).where(eq(runs.id, run.id));
  await db
    .update(socialProjects)
    .set({ runId: run.id, status: 'created', updatedAt: new Date() })
    .where(eq(socialProjects.id, projectId));
  } catch (err) {
    await dropUnfinishedRun(run.id, project.brandId, err);
    throw err;
  }
  return { runId: run.id };
}

/** Who made the run: whoever made its project, else the signed-in user. Never throws. */
async function creditMaker(runId: string, projectId: string): Promise<void> {
  // The channels the project was tagged for are the run's now (lib/channels/targets.ts).
  await carryTargets(projectId, runId);
  const [p] = await db.select({ createdBy: socialProjects.createdBy }).from(socialProjects).where(eq(socialProjects.id, projectId)).catch(() => []);
  if (p?.createdBy) await db.update(runs).set({ createdBy: p.createdBy }).where(eq(runs.id, runId)).catch(() => {});
  else await stampCreator('run', runId);
}
