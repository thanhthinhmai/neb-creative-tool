import { probeDuration } from '../render/ffmpeg';
import { motionCurve } from '../queue/qcRounds';

/**
 * Where in the vendor's clip a shot's action really happens.
 *
 * A person's shot is played at real time: a stretch as long as the shot is
 * cut from the 8 s Veo clip. It was always the first stretch (0 → shot
 * length), and Veo starts slowly: it holds still for ~0.5–1 s and spreads the
 * action over the whole clip, so that first stretch came out still — 0.28–0.54
 * of the reference's motion on six Dodgers shots — while the action was in the
 * clip, a second or two later.
 *
 * This slides a window as long as the shot over the clip, 1/15 s at a time,
 * and keeps the one whose motion is most like the reference shot's:
 *   amount  |ln(ours / reference)| — as much movement as the reference
 *   shape   1 − correlation of the two motion curves — moving when the
 *           reference moves, still when it is still
 * Windows in the clip's last 0.5 s are not used (Veo wanders at the end), and a
 * late start costs a little (details fade in the second half of a Veo clip).
 * Nothing is regenerated: the clip is cut again from the vendor's file at the
 * same speed. The caller decides whether to use it.
 */

const FPS = 15;
const END_MARGIN_S = 0.5;
const SHAPE_WEIGHT = 0.5;
const LATE_FROM_S = 4;
const LATE_WEIGHT = 0.15;

export interface WindowPick {
  fromS: number;
  toS: number;
  /** Our motion ÷ the reference's in the chosen window, and in the current one (fromS 0). */
  motion: number;
  motionAtStart: number;
  /** Correlation of the motion curves in the chosen window (−1..1). */
  shape: number;
  score: number;
}

const mean = (a: number[]) => a.reduce((n, v) => n + v, 0) / Math.max(1, a.length);

function correlation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 5) return 0;
  const x = a.slice(0, n);
  const y = b.slice(0, n);
  const mx = mean(x);
  const my = mean(y);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

/**
 * The best stretch of `clipFile` (the vendor's whole clip) for a shot of `windowS`
 * seconds copying `referenceFile` from `referenceStartS`. Null when either cannot be read.
 */
export async function bestWindow(args: { clipFile: string; referenceFile: string; referenceStartS: number; windowS: number }): Promise<WindowPick | null> {
  const length = await probeDuration(args.clipFile).catch(() => 0);
  const [ours, ref] = await Promise.all([motionCurve(args.clipFile, 0, length || 8), motionCurve(args.referenceFile, args.referenceStartS, args.windowS)]);
  if (!ours?.length || !ref?.length || !(length > 0)) return null;
  const refMean = mean(ref);
  if (!(refMean > 0)) return null;
  const n = Math.max(1, Math.round(args.windowS * FPS));
  const lastStart = Math.floor((length - END_MARGIN_S - args.windowS) * FPS);
  let best: WindowPick | null = null;
  let atStart = 0;
  for (let i = 0; i <= Math.max(0, lastStart) && i + n <= ours.length; i++) {
    const slice = ours.slice(i, i + n);
    const ratio = mean(slice) / refMean;
    if (i === 0) atStart = ratio;
    const shape = correlation(slice, ref);
    const fromS = i / FPS;
    const score = Math.abs(Math.log(Math.max(ratio, 1e-3))) + SHAPE_WEIGHT * (1 - shape) + LATE_WEIGHT * Math.max(0, fromS - LATE_FROM_S);
    if (!best || score < best.score) {
      best = { fromS: +fromS.toFixed(2), toS: +(fromS + args.windowS).toFixed(2), motion: +ratio.toFixed(2), motionAtStart: 0, shape: +shape.toFixed(2), score: +score.toFixed(3) };
    }
  }
  if (best) best.motionAtStart = +atStart.toFixed(2);
  return best;
}
