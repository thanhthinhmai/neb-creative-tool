import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { run as ffmpeg } from '../render/ffmpeg';
import { motionTrack } from './clipMeasure';
import type { CutTransition } from './transitions';

/**
 * What happens INSIDE a reference shot, for the analysis (lib/social/analyze.ts):
 *
 *   whole shot   12 moments; a shot over 2.4 s gets 5 a second (at most 60)
 *   fast part    24 frames a second, only the stretch where the picture changes
 *                fast (measured from every frame, no AI): a lid coming off, a
 *                garment pulled out, a swing
 *   opening      24 frames a second, the first half second, where a shot starts with
 *                a move that then settles
 *
 * Why: the analysis saw only the first and last frame. A man who steps forward,
 * fixes his cap and lowers his hand stands still in both (49ers box reference,
 * shot 4), a jersey that turns away and back ends as it began (Rays shot 6):
 * the plan never knew, and the clip prompt could not say it (2026-12-23).
 */

const MOMENTS = 12;
const PER_SECOND = 5;
const MAX_MOMENTS = 60;
const FAST_FPS = 24;
/** Change per second (mean grey levels, MotionTrack.whole) from which a stretch is fast; the hard references read 40–350 in ordinary moves, 450–1350 in fast ones. */
const FAST = 400;
const BIN = 0.125;
const MAX_FAST_S = 1;
/** Pictures the sheets may add to one request: past it, fast parts are left out first, then long shots go back to 12 moments. */
const MAX_SHEETS = 40;

/** Change per second in the first 0.2 s, and against the rest of the shot, from which a shot opens with a move. */
const OPENING = { least: 60, ratio: 2, looksS: 0.5 };

export interface SheetPlan {
  moments: number;
  /** The shot starts with a move that then settles: seconds into the shot to look at closely; null when it does not. */
  opening: { fromS: number; toS: number } | null;
  /** The fast stretch, seconds into the shot; null when nothing is fast. */
  fast: { fromS: number; toS: number } | null;
}

/** The longest stretch of a shot that changes fast; one lone bin is a cut or a flash, not a move. */
export function fastStretch(track: { t: number[]; whole: number[] }, seconds: number): { fromS: number; toS: number } | null {
  const bins = Math.max(1, Math.ceil(seconds / BIN));
  const sum = new Array<number>(bins).fill(0);
  const count = new Array<number>(bins).fill(0);
  track.t.forEach((t, i) => {
    const b = Math.min(bins - 1, Math.floor(t / BIN));
    sum[b] += track.whole[i];
    count[b]++;
  });
  const fast = sum.map((s, i) => count[i] > 0 && s / count[i] >= FAST);
  let best: [number, number] | null = null;
  for (let i = 0; i < bins; i++) {
    if (!fast[i]) continue;
    let j = i;
    while (j + 1 < bins && (fast[j + 1] || (j + 2 < bins && fast[j + 2]))) j++;
    if (j > i && (!best || j - i > best[1] - best[0])) best = [i, j];
    i = j;
  }
  if (!best) return null;
  const fromS = Math.max(0, (best[0] - 1) * BIN);
  return { fromS, toS: Math.min(seconds, fromS + MAX_FAST_S, (best[1] + 2) * BIN) };
}

/**
 * A move the shot opens with and that then settles: a jersey that comes in at an angle and turns to
 * face the camera in 0.35 s (Longhorns shot 6, 2026-12-24). Two tiles of the whole shot cover it and the
 * analysis said "hangs still"; the start frame was drawn at an angle and the video model made up a turn
 * away and back. Where the product settles, our shot starts settled (video.ts settledStills). `skipS`: the transition the shot opens with, which is not a move. Only a closer look,
 * never a verdict: on 269 reference shots a fade or a small shake also passed.
 */
export function openingMove(track: { t: number[]; whole: number[] }, seconds: number, skipS = 0): { fromS: number; toS: number } | null {
  const from = Math.max(0.04, skipS);
  const between = (a: number, b: number) => track.whole.filter((_, i) => track.t[i] >= a && track.t[i] < b);
  const first = between(from, from + 0.2);
  const rest = between(from + 0.6, seconds - 0.15).sort((a, b) => a - b);
  if (first.length < 3 || rest.length < 6) return null;
  const start = first.reduce((n, v) => n + v, 0) / first.length;
  if (start < OPENING.least || start < OPENING.ratio * Math.max(1, rest[rest.length >> 1])) return null;
  return { fromS: skipS, toS: Math.min(seconds, skipS + OPENING.looksS) };
}

const sheetsOf = (p: SheetPlan) => Math.ceil(p.moments / MOMENTS) + (p.opening ? 1 : 0) + (p.fast ? Math.ceil(((p.fast.toS - p.fast.fromS) * FAST_FPS) / MOMENTS) : 0);

/** How each shot is looked at, within MAX_SHEETS for the whole video. */
export async function planSheets(file: string, shots: { startS: number; endS: number; cutIn?: CutTransition }[]): Promise<SheetPlan[]> {
  const plans: SheetPlan[] = [];
  for (const s of shots) {
    const seconds = s.endS - s.startS;
    const track = await motionTrack(file, s.startS, seconds);
    const fast = track ? fastStretch(track, seconds) : null;
    const opening = track ? openingMove(track, seconds, Math.max(s.cutIn?.into.whipInS ?? 0, s.cutIn?.into.flashInS ?? 0)) : null;
    // The fast part shows the opening already when it starts there.
    plans.push({ moments: Math.min(MAX_MOMENTS, Math.max(MOMENTS, Math.ceil(seconds * PER_SECOND))), fast, opening: fast && opening && fast.fromS <= opening.fromS + 0.05 ? null : opening });
  }
  const total = () => plans.reduce((n, p) => n + sheetsOf(p), 0);
  if (total() > MAX_SHEETS) for (const p of plans) p.fast = null;
  if (total() > MAX_SHEETS) for (const p of plans) p.opening = null;
  if (total() > MAX_SHEETS) for (const p of plans) p.moments = MOMENTS;
  return plans;
}

async function sheets(file: string, fromS: number, seconds: number, fps: number, dir: string, name: string): Promise<Buffer[]> {
  await ffmpeg([
    '-ss', fromS.toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-an',
    '-vf', `fps=${fps.toFixed(4)},scale=256:-2,tile=6x2:padding=3:color=white`,
    '-q:v', '4', path.join(dir, `${name}-%02d.jpg`),
  ]);
  const files = (await readdir(dir)).filter((f) => f.startsWith(`${name}-`)).sort();
  return Promise.all(files.map((f) => readFile(path.join(dir, f))));
}

/** The labelled sheets of one shot. Empty when they cannot be made: the first and last frames still go. */
export async function shotSheets(file: string, shot: { startS: number; endS: number }, plan: SheetPlan): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  const seconds = shot.endS - shot.startS;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shot-sheets-'));
  try {
    const out: Anthropic.Beta.BetaContentBlockParam[] = [];
    const add = (label: string, bufs: Buffer[], fromS: number, fps: number) =>
      bufs.forEach((b, i) => {
        out.push(
          { type: 'text', text: `${label}${bufs.length > 1 ? `, sheet ${i + 1} of ${bufs.length}` : ''}: left to right, top row then bottom row, from ${(fromS + (i * MOMENTS) / fps).toFixed(2)}s, one tile every ${(1 / fps).toFixed(2)}s (white = past the end):` },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b.toString('base64') } },
        );
      });
    const fps = plan.moments / seconds;
    add('THROUGH THE SHOT', await sheets(file, shot.startS, seconds, fps, dir, 'all'), 0, fps);
    if (plan.opening) add('OPENING (measured: the picture changes much more here than in the rest of the shot)', await sheets(file, shot.startS + plan.opening.fromS, plan.opening.toS - plan.opening.fromS, FAST_FPS, dir, 'open'), plan.opening.fromS, FAST_FPS);
    if (plan.fast) add('FAST PART, close in time', await sheets(file, shot.startS + plan.fast.fromS, plan.fast.toS - plan.fast.fromS, FAST_FPS, dir, 'fast'), plan.fast.fromS, FAST_FPS);
    return out;
  } catch (err) {
    console.error('[social] shot sheets failed:', err instanceof Error ? err.message : err);
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
