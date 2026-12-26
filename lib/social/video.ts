import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { run as ffmpeg, probeDuration, FFMPEG } from '../render/ffmpeg';

const exec = promisify(execFile);
import { save } from '../storage';
import { stillOf, type StillMove } from './stillShot';
import { sharpStillAt } from './sharpStill';
import { cameraMotionOf, type CameraMotion } from './cameraMove';
import { endFadeOf } from './endFade';
import { cutFramingAt, cutFramingOn, type CutFraming } from './cutFraming';
import { describeCuts, flashInShot, frameTrack, gradualCuts, mixCuts, FPS as T_FPS, SIDE as T_SIDE, type CutTransition, type FrameTrack } from './transitions';

/**
 * A reference video, cut into shots.
 *
 * Shot boundaries come from ffmpeg's scene-change score — the same signal an
 * editor's "detect cuts" uses. Social edits cut fast, so two guards keep the
 * list usable: a flicker shorter than MIN_SHOT is folded into the shot before
 * it, and a reel with more than MAX_SHOTS cuts is merged down (shortest first)
 * so the analysis and the rebuild stay a sensible size.
 */

export interface DetectedShot {
  index: number;
  startS: number;
  endS: number;
  /** A still from the middle of the shot, for the UI. */
  keyframeUrl: string;
  /**
   * The shot's first and last frames, full size: what the analysis reads the
   * motion from, and what the image model redraws with our product in it.
   * Absent on projects analysed before shots were copied.
   */
  firstFrameUrl?: string;
  lastFrameUrl?: string;
  /**
   * The transition into this shot (lib/social/transitions.ts): its kind, and the
   * clip edits that copy it — `into` on this shot, `outOf` on the shot before.
   * Absent on the first shot and on projects analysed before transitions were read.
   */
  cutIn?: CutTransition;
  /**
   * The shot is a still picture — frozen, or moved as a whole at an even zoom and
   * pan (lib/social/stillShot.ts). Absent when it is filmed, and on older analyses.
   */
  still?: StillMove;
  /**
   * The camera move measured from every frame (lib/social/cameraMove.ts): a slow
   * push-in or small pan the first and last frames alone do not show. Absent on
   * still pictures, too-short shots and older analyses.
   */
  camera?: CameraMotion;
  /**
   * The picture across the cut into this shot, measured (lib/social/cutFraming.ts):
   * closer on the shot before, wider, the same framing (a jump cut), or new. Info for
   * drawing the frames (one set, person and light) — never a crop. Absent on the first
   * shot and on older analyses.
   */
  framingIn?: CutFraming;
  /** The last shot only: the video fades to black over its last seconds (lib/social/endFade.ts). */
  fadeOutS?: number;
}

/** SOCIAL_STILLS=off: do not look for still shots. */
const STILLS = (process.env.SOCIAL_STILLS ?? 'on') !== 'off';

/** SOCIAL_TRANSITIONS=off: cut as before (no hidden cuts, no flash check, no transitions). */
const TRANSITIONS = (process.env.SOCIAL_TRANSITIONS ?? 'on') !== 'off';

/** Back off from the cut so the last frame is still this shot, not the next. */
const LAST_FRAME_MARGIN_S = 0.06;

const SCENE_THRESHOLD = Number(process.env.SOCIAL_SCENE_THRESHOLD ?? 0.28);
/** ffmpeg's own scene score: reads structure and brightness, misses same-brightness colour cuts. */
const STRUCTURE_THRESHOLD = 0.22;
const MIN_SHOT = 0.35;
const MAX_SHOTS = 24;

/**
 * Cut points, from colour differences between consecutive frames.
 *
 * ffmpeg's built-in scene score reads mostly luma: a hard cut between two
 * shots of similar brightness — a red jersey to a green one — scored near zero
 * and was missed. Here every frame is shrunk to 32x32 and compared on all three
 * colour channels; a cut is a difference well above the threshold AND far above
 * the motion around it, so a fast pan or a flash does not count.
 */
const SAMPLE_FPS = 15;
const SIDE = 32;

async function colourCuts(file: string): Promise<number[]> {
  const { stdout } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-vf', `fps=${SAMPLE_FPS},scale=${SIDE}:${SIDE}`,
     '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 },
  );
  const frameBytes = SIDE * SIDE * 3;
  const frames = Math.floor(stdout.length / frameBytes);
  const diffs: number[] = [0];
  for (let f = 1; f < frames; f++) {
    let sum = 0;
    const a = (f - 1) * frameBytes;
    const b = f * frameBytes;
    for (let i = 0; i < frameBytes; i++) sum += Math.abs(stdout[a + i] - stdout[b + i]);
    diffs.push(sum / frameBytes / 255);
  }
  const cuts: number[] = [];
  for (let f = 1; f < frames; f++) {
    const around = diffs.slice(Math.max(1, f - 4), f).concat(diffs.slice(f + 1, f + 5)).sort((x, y) => x - y);
    const median = around.length ? around[Math.floor(around.length / 2)] : 0;
    if (diffs[f] > SCENE_THRESHOLD / 2 && diffs[f] > median * 3 + 0.02) cuts.push(f / SAMPLE_FPS);
  }
  return cuts;
}

export function shotsFromCuts(cuts: number[], duration: number): { startS: number; endS: number }[] {
  const edges = [0, ...cuts.filter((t) => t < duration).sort((a, b) => a - b), duration];
  let shots: { startS: number; endS: number }[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const s = { startS: edges[i], endS: edges[i + 1] };
    if (s.endS - s.startS < MIN_SHOT && shots.length) shots[shots.length - 1].endS = s.endS;
    else shots.push(s);
  }
  // A very short FIRST shot has no shot before it to join: fold it forwards.
  if (shots.length > 1 && shots[0].endS - shots[0].startS < MIN_SHOT) {
    shots[1].startS = 0;
    shots = shots.slice(1);
  }
  while (shots.length > MAX_SHOTS) {
    let k = 0;
    for (let i = 1; i < shots.length; i++) {
      if (shots[i].endS - shots[i].startS < shots[k].endS - shots[k].startS) k = i;
    }
    const into = k === 0 ? 1 : k - 1;
    shots[into] = {
      startS: Math.min(shots[into].startS, shots[k].startS),
      endS: Math.max(shots[into].endS, shots[k].endS),
    };
    shots.splice(k, 1);
  }
  return shots.map((s) => ({ startS: +s.startS.toFixed(3), endS: +s.endS.toFixed(3) }));
}

/**
 * The shots of a video and the transition at each cut, without stills: what
 * detectShots works from (and what scripts/bench-transitions.ts measures).
 * `transitions: false` cuts as before transitions were read.
 */
export async function findShots(file: string, durationS: number, opts: { transitions?: boolean } = {}): Promise<{ shots: { startS: number; endS: number }[]; described: CutTransition[] }> {
  let cuts = await cutTimes(file);
  const track = (opts.transitions ?? TRANSITIONS) ? await transitionTrack(file).catch(() => null) : null;
  if (track) {
    // A flash inside one shot is not a cut; a cut hidden in a flash or a whip is.
    cuts = cuts.filter((t) => !flashInShot(track, t));
    cuts = [...cuts, ...gradualCuts(track, cuts)].sort((a, b) => a - b);
    // A cut hidden in a fade, dissolve or wipe: the frames between are mixes of the two shots.
    cuts = [...cuts, ...mixCuts(track, cuts)].sort((a, b) => a - b);
  }
  const shots = shotsFromCuts(cuts, durationS);
  return { shots, described: track ? describeCuts(track, shots.slice(1).map((s) => s.startS)) : [] };
}

/** A transition's tail is fainter than the motion it is measured by: this much more is left out of the stills. */
const WHIP_MARGIN_S = 0.1;

/**
 * When a shot's first and last stills are taken: after the whip it opens with and
 * before the one it ends with. The edit adds the whip itself (ClipPost), so a still
 * from inside it puts the effect in the drawn frame: an unboxing's end frame was a
 * blur and the video model made up the jersey, and a glitch cut's torn slices were
 * drawn into the product (49ers, 2026-12-23/24). Never more than 30% in from an edge.
 */
export function edgeStills(s: { startS: number; endS: number }, cutIn?: CutTransition, cutOut?: CutTransition): { first: number; last: number } {
  const most = 0.3 * (s.endS - s.startS);
  const skip = (whipS?: number) => (whipS ? Math.min(whipS + WHIP_MARGIN_S, most) : 0);
  const first = s.startS + (skip(cutIn?.into.whipInS) || 0.01);
  return { first, last: Math.max(first, s.endS - skip(cutOut?.outOf.whipOutS) - LAST_FRAME_MARGIN_S) };
}

export async function detectShots(file: string, key: string): Promise<{ durationS: number; shots: DetectedShot[] }> {
  const durationS = await probeDuration(file);
  if (!(durationS > 0)) throw new Error('That file could not be read as video.');
  const { shots, described } = await findShots(file, durationS);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-keyframes-'));
  try {
    const out: DetectedShot[] = [];
    // The moment is in the name: a reference read again after the moments changed kept its old pictures.
    const still = async (at: number, name: string, width: number) => {
      const jpg = path.join(dir, `${name}.jpg`);
      await ffmpeg(['-ss', Math.max(0, at).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-q:v', '2', jpg]);
      return (await save({ data: await readFile(jpg), ext: 'jpg', key: `social-${name}|${at.toFixed(3)}|${key}` })).url;
    };
    const fadeOutS = await endFadeOf(file, durationS).catch(() => null);
    for (const [index, s] of shots.entries()) {
      const edge = edgeStills(s, index > 0 ? described[index - 1] : undefined, described[index]);
      const at = {
        first: await sharpStillAt(file, edge.first, 1, s).catch(() => edge.first),
        last: await sharpStillAt(file, edge.last, -1, s).catch(() => edge.last),
      };
      out.push({
        index,
        startS: s.startS,
        endS: s.endS,
        keyframeUrl: await still(s.startS + (s.endS - s.startS) / 2, `keyframe-${index}`, 512),
        firstFrameUrl: await still(at.first, `first-${index}`, 1080),
        lastFrameUrl: await still(at.last, `last-${index}`, 1080),
        ...(index > 0 && described[index - 1] ? { cutIn: described[index - 1] } : {}),
        ...(fadeOutS && index === shots.length - 1 ? { fadeOutS } : {}),
        ...(await stillFor(file, s.startS, s.endS)),
      });
      const shot = out[out.length - 1];
      if (!shot.still) Object.assign(shot, await cameraFor(file, s.startS, s.endS));
      if (index > 0 && cutFramingOn()) {
        const framingIn = await cutFramingAt(file, s.startS, shots[index - 1].startS, s.endS).catch(() => null);
        if (framingIn) shot.framingIn = framingIn;
      }
    }
    return { durationS, shots: out };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** When our shot starts with the product already in place: seconds into the reference's shot, or null when it starts with it (settledStills). */
export function settledStart(settledS: number | null | undefined, shotSeconds: number): number | null {
  return !settledS || settledS <= 0.05 || settledS > LATEST_SETTLE_S || settledS > 0.4 * shotSeconds ? null : settledS;
}
/** The latest a settling product is waited for, seconds into the shot. */
const LATEST_SETTLE_S = 0.8;

/**
 * Where the product swings or turns into place first (settledS, lib/social/analyze.ts), the shot's first
 * still is taken again once it is in place. Drawn at an angle, a hanging jersey was turned by the video
 * model on both takes, told to hang still and told to settle (Longhorns shot 6, 2026-12-24; veoRisks.ts
 * hanging_turn: 6 of 6 before that). What is lost is a third of a second of settling.
 */
export async function settledStills(file: string, key: string, shots: DetectedShot[], read: { index: number; settledS?: number | null }[]): Promise<DetectedShot[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-settled-'));
  try {
    return await Promise.all(
      shots.map(async (s) => {
        const settled = settledStart(read.find((r) => r.index === s.index)?.settledS, s.endS - s.startS);
        if (settled == null) return s;
        const at = s.startS + settled + 0.05;
        const jpg = path.join(dir, `${s.index}.jpg`);
        await ffmpeg(['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', "scale='min(1080,iw)':-2", '-q:v', '2', jpg]);
        const { url } = await save({ data: await readFile(jpg), ext: 'jpg', key: `social-first-${s.index}|${at.toFixed(3)}|${key}` });
        return { ...s, firstFrameUrl: url };
      }),
    );
  } catch (err) {
    console.error('[social] settled still failed:', err instanceof Error ? err.message : err);
    return shots;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** `{ still }` when the shot is a still picture, else nothing. Never throws. */
async function stillFor(file: string, startS: number, endS: number): Promise<{ still?: StillMove }> {
  if (!STILLS) return {};
  const still = await stillOf(file, startS, endS).catch(() => null);
  return still ? { still } : {};
}

/** `{ camera }` measured, or nothing. Never throws. */
async function cameraFor(file: string, startS: number, endS: number): Promise<{ camera?: CameraMotion }> {
  const camera = await cameraMotionOf(file, startS, endS).catch(() => null);
  return camera ? { camera } : {};
}

/** Every frame at FPS, SIDE×SIDE RGB, for the transition reading (lib/social/transitions.ts). */
export async function transitionTrack(file: string): Promise<FrameTrack> {
  const { stdout } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-vf', `fps=${T_FPS},scale=${T_SIDE}:${T_SIDE}`, '-an', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 },
  );
  return frameTrack(stdout);
}

/** ffmpeg's scene detector: precise timestamps, catches cuts between shots of similar colour. */
async function structureCuts(file: string): Promise<number[]> {
  const { stderr } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-i', file, '-vf', `select='gt(scene,${STRUCTURE_THRESHOLD})',showinfo`, '-an', '-f', 'null', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  ).catch((e: { stderr?: string }) => ({ stderr: e.stderr ?? '' }));
  return [...String(stderr).matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter((t) => t > 0);
}

/**
 * Both detectors, merged. Each misses what the other sees: structure misses a
 * red-to-green cut of equal brightness; colour misses a cut between two shots
 * of the same person in the same kitchen. Cuts within 0.3s of each other are
 * one cut, timed by the structure detector (frame-accurate) when it has it.
 */
export async function cutTimes(file: string): Promise<number[]> {
  const [structure, colour] = await Promise.all([structureCuts(file), colourCuts(file)]);
  const merged = [...structure];
  for (const c of colour) if (!merged.some((m) => Math.abs(m - c) < 0.3)) merged.push(c);
  return merged.sort((a, b) => a - b);
}
