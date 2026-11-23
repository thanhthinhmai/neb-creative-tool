import type { ClipPost } from './templateTypes';

/**
 * Transitions at a reference video's cuts, read from tiny frames (no AI), after
 * rea-video's shots.py / transitions.py (github.com/JuneYaooo/rea-video,
 * Apache-2.0): a transition is "steady picture A, a ramp, steady picture B".
 *
 *   gradualCuts  cuts the frame-to-frame detectors miss because the change is
 *                spread over a few frames: a whip or a flash hides the cut, so
 *                the biggest frame difference is only ~2× its neighbours (the
 *                Longhorns reference's flash + whip at 3.2 s was merged into one
 *                5.8 s shot and split by hand). Accepted only with evidence of a
 *                cut inside the ramp — a flash, or one frame that changes far more
 *                than the frames around it — so a pan or a push-in, which also
 *                goes from one steady picture to another, is not a cut.
 *   flashInShot  a cut that is only a flash (a camera flash, a light leak): the
 *                same picture before and after, brighter in between.
 *   describe     what happens at a cut, as the clip edit (ClipPost) that copies
 *                it: flashInS / flashOutS, whipInS / whipOutS. A fade to black is
 *                reported, not applied (fades stay the planner's and the user's).
 *
 * Frames: grey-free RGB at FPS frames a second, SIDE×SIDE (lib/social/video.ts).
 */
export const FPS = 30;
export const SIDE = 32;

export interface FrameTrack {
  /** Mean luma (0–255) per frame. */
  luma: number[];
  /** Mean absolute RGB difference to the previous frame (0–255); d[0] = 0. */
  d: number[];
  /** Mean absolute RGB difference between two frames. */
  dist: (a: number, b: number) => number;
  n: number;
}

export function frameTrack(rgb: Buffer): FrameTrack {
  const fb = SIDE * SIDE * 3;
  const n = Math.floor(rgb.length / fb);
  const luma: number[] = [];
  const d: number[] = [0];
  const dist = (a: number, b: number) => {
    let s = 0;
    for (let i = 0; i < fb; i++) s += Math.abs(rgb[a * fb + i] - rgb[b * fb + i]);
    return s / fb;
  };
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = 0; i < SIDE * SIDE; i++) {
      const o = f * fb + i * 3;
      s += 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2];
    }
    luma.push(s / (SIDE * SIDE));
    if (f > 0) d.push(dist(f - 1, f));
  }
  return { luma, d, dist, n };
}

export const TRANSITION_LIMITS = {
  /** A ramp's biggest frame difference must reach this (0–255 RGB). */
  peak: 12,
  /** A frame counts as steady when its difference is under max(steadyFloor, steadyRel × peak). */
  steadyFloor: 3,
  steadyRel: 0.2,
  /** The ramp may last at most this long on each side of its peak. */
  rampS: 0.8,
  /** The steady pictures before and after must differ this much to be two shots. */
  change: 20,
  /** A flash: the ramp brighter than both steady ends by this much luma. */
  flash: 15,
  /** A spike: the peak frame this many times the biggest of the 3 frames each side. */
  spike: 1.8,
  /** A new cut must be this far from a cut already found. */
  apartS: 0.3,
  /** A flash inside one shot: before and after differ less than this. */
  samePicture: 8,
  /** A whip: the frames around the cut move this many times the shot's usual motion. */
  whip: 2.5,
} as const;

const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const mean = (a: number[]) => (a.length ? a.reduce((n, v) => n + v, 0) / a.length : 0);
const range = (tr: FrameTrack, a: number, b: number) => {
  const out: number[] = [];
  for (let i = Math.max(0, a); i <= Math.min(tr.n - 1, b); i++) out.push(i);
  return out;
};

/** The steady frames either side of a ramp peaking at frame f, or null when it does not settle in rampS. */
function steadyEnds(tr: FrameTrack, f: number): { a: number; b: number } | null {
  const L = TRANSITION_LIMITS;
  const st = Math.max(L.steadyFloor, L.steadyRel * tr.d[f]);
  const reach = Math.round(L.rampS * FPS);
  let k = f - 1;
  while (k > 0 && f - k <= reach && tr.d[k] > st) k--;
  if (f - k > reach || k <= 0) return null;
  // d[k] is small: frames k-1 and k are alike; k-1 is the steady picture before.
  const a = k - 1;
  k = f + 1;
  while (k < tr.n && k - f <= reach && tr.d[k] > st) k++;
  if (k - f > reach || k >= tr.n) return null;
  return { a: Math.max(0, a), b: k };
}

function flashAt(tr: FrameTrack, a: number, b: number): number {
  const peak = Math.max(...range(tr, a, b).map((i) => tr.luma[i]));
  return peak - Math.max(tr.luma[a], tr.luma[b]);
}

function spikeAt(tr: FrameTrack, f: number): number {
  const around = [...range(tr, f - 3, f - 1), ...range(tr, f + 1, f + 3)].map((i) => tr.d[i]);
  return tr.d[f] / Math.max(1, ...around);
}

/** Cuts hidden in a ramp (seconds), not within apartS of `known`. */
export function gradualCuts(tr: FrameTrack, known: number[]): number[] {
  const L = TRANSITION_LIMITS;
  const out: number[] = [];
  const taken = (t: number) => [...known, ...out].some((k) => Math.abs(k - t) < L.apartS);
  for (let f = 2; f < tr.n - 2; f++) {
    if (tr.d[f] < L.peak) continue;
    if (range(tr, f - 3, f + 3).some((i) => i !== f && tr.d[i] > tr.d[f])) continue;
    const t = f / FPS;
    if (taken(t)) continue;
    const ends = steadyEnds(tr, f);
    if (!ends) continue;
    if (tr.dist(ends.a, ends.b) < L.change) continue;
    if (flashAt(tr, ends.a, ends.b) < L.flash && spikeAt(tr, f) < L.spike) continue;
    out.push(Math.round(t * 1000) / 1000);
  }
  return out;
}

/** A cut at `t` that is only a flash inside one shot: the same picture either side. */
export function flashInShot(tr: FrameTrack, t: number): boolean {
  const L = TRANSITION_LIMITS;
  const f = Math.round(t * FPS);
  if (f < 6 || f + 9 >= tr.n) return false;
  const lift = Math.max(...range(tr, f - 2, f + 6).map((i) => tr.luma[i])) - Math.max(tr.luma[f - 6], tr.luma[f + 9]);
  return lift >= L.flash && tr.dist(f - 6, f + 9) < L.samePicture;
}

export interface CutTransition {
  atS: number;
  kind: 'cut' | 'flash' | 'whip' | 'flash+whip' | 'fade';
  /** The edit that copies it on the shot that starts here. */
  into: Pick<ClipPost, 'flashInS' | 'whipInS'>;
  /** The edit that copies it on the shot that ends here. */
  outOf: Pick<ClipPost, 'flashOutS' | 'whipOutS'>;
}

const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)) * 100) / 100;

/**
 * What happens at each cut. `cuts` are all the cut times (seconds, rising);
 * each cut is read between its neighbours so one shot's motion never counts
 * for the next transition.
 */
export function describeCuts(tr: FrameTrack, cuts: number[]): CutTransition[] {
  const L = TRANSITION_LIMITS;
  const frames = cuts.map((t) => Math.round(t * FPS));
  return frames.map((f, k) => {
    const prev = k > 0 ? frames[k - 1] : 0;
    const next = k + 1 < frames.length ? frames[k + 1] : tr.n - 1;
    const res: CutTransition = { atS: cuts[k], kind: 'cut', into: {}, outOf: {} };
    if (f < 2 || f >= tr.n - 2) return res;
    // The shots' usual motion, away from any cut.
    const quiet = [...range(tr, prev + 3, f - 10), ...range(tr, f + 10, next - 3)].map((i) => tr.d[i]);
    const baseline = Math.max(1, median(quiet));
    const e = Math.max(4, 0.2 * tr.d[f]);
    let pre = 0;
    while (f - 1 - pre > prev + 1 && pre < 30 && tr.d[f - 1 - pre] > e) pre++;
    let post = 0;
    while (f + 1 + post < next - 1 && post < 30 && tr.d[f + 1 + post] > e) post++;
    const busy = mean([...range(tr, f - pre, f - 1), ...range(tr, f + 1, f + post)].map((i) => tr.d[i]));
    const whip = pre >= 2 && post >= 2 && busy >= L.whip * baseline;

    const before = mean(range(tr, Math.max(prev + 1, f - 12), Math.max(prev + 1, f - 6)).map((i) => tr.luma[i]));
    const after = mean(range(tr, Math.min(next - 1, f + 15), Math.min(next - 1, f + 21)).map((i) => tr.luma[i]));
    const win = range(tr, f - 3, Math.min(next - 1, f + 6));
    let top = win[0] ?? f;
    for (const i of win) if (tr.luma[i] > tr.luma[top]) top = i;
    const peak = tr.luma[top];
    const flash = peak - Math.max(before, after) >= L.flash;

    if (flash) {
      // The render's flash fades as (1 − t/d)^1.5 (lib/social/replica.ts): it is at half at t = 0.37 d.
      let k50 = top;
      while (k50 < next - 1 && tr.luma[k50] - after >= 0.5 * (peak - after)) k50++;
      res.into.flashInS = clamp((k50 - f) / FPS / 0.37, 0.1, 1.5);
      let kb = Math.min(top, f);
      while (kb > prev + 1 && tr.luma[kb] - before >= 0.1 * (peak - before)) kb--;
      if (f - kb >= 2) res.outOf.flashOutS = clamp((f - kb) / FPS, 0.05, 1);
    }
    if (whip) {
      res.into.whipInS = clamp((post + 1) / FPS, 0.05, 1);
      res.outOf.whipOutS = clamp(pre / FPS, 0.05, 1);
    }
    const dark = Math.min(...range(tr, f - 3, f + 1).map((i) => tr.luma[i]));
    res.kind = flash && whip ? 'flash+whip' : flash ? 'flash' : whip ? 'whip' : dark < 16 && before > 30 ? 'fade' : 'cut';
    return res;
  });
}
