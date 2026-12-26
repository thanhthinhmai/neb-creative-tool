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
  /** Frame f's RGB bytes (SIDE×SIDE×3). */
  px: (f: number) => Buffer;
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
  return { luma, d, dist, px: (f) => rgb.subarray(f * fb, (f + 1) * fb), n };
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
  /**
   * …and nearly the whole picture moves in the two frames each side of it: real whips
   * measured 59–85% of the pixels, a jersey carried quickly into a still wardrobe 35%
   * (49ers unboxing, 2026-12-23: read as a 0.63 s whip on a 0.73 s shot, it doubled the jersey in every take).
   */
  whipShare: 0.48,
  /** A pixel moved when its summed RGB difference to the frame before is above this. */
  whipPixel: 12,
  /** The smear copied onto our clip lasts at most this long, and at most this share of its shot. */
  whipMaxS: 0.3,
  whipMaxShare: 0.25,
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

/**
 * How far frame M is from being a mix of frames A and B, as a share of how
 * much A and B differ: the better of a blend (every pixel (1−α)·A + α·B — a
 * fade or dissolve) and a pick (every pixel either A's or B's — a wipe, an
 * iris, a cover or reveal). A camera move inside one take is neither: its
 * pixels are shifted, not mixed. Also returns the blend's α.
 */
export function mixResidual(A: Buffer, B: Buffer, M: Buffer): { residual: number; alpha: number } {
  let num = 0;
  let den = 0;
  for (let i = 0; i < A.length; i++) {
    const ba = B[i] - A[i];
    num += (M[i] - A[i]) * ba;
    den += ba * ba;
  }
  const alpha = den > 0 ? Math.min(1, Math.max(0, num / den)) : 0;
  let blend = 0;
  let pick = 0;
  let ab = 0;
  for (let p = 0; p < A.length; p += 3) {
    let ea = 0;
    let eb = 0;
    for (let c = 0; c < 3; c++) {
      const i = p + c;
      blend += Math.abs(M[i] - (A[i] + alpha * (B[i] - A[i])));
      ea += Math.abs(M[i] - A[i]);
      eb += Math.abs(M[i] - B[i]);
      ab += Math.abs(A[i] - B[i]);
    }
    pick += Math.min(ea, eb);
  }
  return { residual: ab > 0 ? Math.min(blend, pick) / ab : 1, alpha };
}

export const MIX_LIMITS = {
  /** A mixing transition lasts from minFrames to maxFrames frames. */
  minFrames: 4,
  maxFrames: 36,
  /** Either end is still: its frame difference under this, and the frames 2 beyond it this alike. */
  stillD: 2.5,
  stillSide: 4,
  /** The two ends differ at least this much (0–255 RGB). */
  change: 20,
  /** Most of the frames between are mixes of the two ends this closely (share of their difference). */
  residual: 0.22,
  /**
   * The two ends differ over at least this share of the frame: a transition
   * replaces the whole picture. A person turning in front of a still room
   * changes a third of it, and its in-between poses read as a "pick" of the
   * two ends (16 false cuts in 40 vendor clips before this, 2026-11-23).
   */
  changedShare: 0.55,
  /** A pixel counts as changed above this summed RGB difference. */
  changedPixel: 60,
  /** Ends whose grey pictures, each normalised, differ less than this are one picture re-lit (exposure, a light). */
  sameStructure: 0.5,
  /** Seconds kept clear around a known cut (a flash's glow fading is literally a blend toward white). */
  clearS: 0.6,
} as const;

/** The share of pixels that change between two frames. */
export function changedShare(A: Buffer, B: Buffer, pixel: number = MIX_LIMITS.changedPixel): number {
  let n = 0;
  for (let p = 0; p < A.length; p += 3) {
    if (Math.abs(A[p] - B[p]) + Math.abs(A[p + 1] - B[p + 1]) + Math.abs(A[p + 2] - B[p + 2]) > pixel) n++;
  }
  return n / (A.length / 3);
}

/**
 * Mean difference of the two frames' coarse grey pictures (8×8 blocks) after
 * each is normalised (mean 0, spread 1). Coarse, so a shot re-lit or thrown
 * out of focus still reads as itself: a diorama's lights dimming and a Veo
 * focus pulse each passed as a dissolve at full 32×32 detail.
 */
export function structureDistance(A: Buffer, B: Buffer): number {
  const BLOCK = 4;
  const cells = SIDE / BLOCK;
  const grey = (X: Buffer) => {
    const g = new Array<number>(cells * cells).fill(0);
    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        const p = (y * SIDE + x) * 3;
        g[Math.floor(y / BLOCK) * cells + Math.floor(x / BLOCK)] += (0.299 * X[p] + 0.587 * X[p + 1] + 0.114 * X[p + 2]) / (BLOCK * BLOCK);
      }
    }
    const m = g.reduce((s, v) => s + v, 0) / g.length;
    const sd = Math.sqrt(g.reduce((s, v) => s + (v - m) * (v - m), 0) / g.length) || 1;
    return g.map((v) => (v - m) / sd);
  };
  const a = grey(A);
  const b = grey(B);
  return a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
}

/**
 * Cuts hidden in a fade, dissolve or wipe (seconds), not near `known`: a
 * stretch between two still pictures that differ, every frame of which is a
 * mix of the two (mixResidual). No flash or spike is needed: the mix itself is
 * the evidence — a pan or a push-in shifts pixels and does not pass. The cut is
 * where the blend passes half, else the middle of the stretch. Conservative: a
 * hand-held shot never has still ends and is left to the other detectors.
 */
export function mixCuts(tr: FrameTrack, known: number[]): number[] {
  const L = MIX_LIMITS;
  const out: number[] = [];
  const still = (f: number) => f > 2 && f < tr.n - 3 && tr.d[f] <= L.stillD;
  let a = 3;
  while (a < tr.n - L.minFrames - 3) {
    if (!still(a) || tr.d[a + 1] <= L.stillD || tr.dist(a - 2, a) > L.stillSide) {
      a++;
      continue;
    }
    let found: { b: number; cut: number } | null = null;
    for (let b = a + L.minFrames; b <= Math.min(tr.n - 4, a + L.maxFrames); b++) {
      if (!still(b + 1) || tr.dist(b, b + 2) > L.stillSide) continue;
      if (tr.dist(a, b) < L.change) continue;
      const tFrom = a / FPS - L.clearS;
      const tTo = b / FPS + L.clearS;
      if ([...known, ...out].some((k) => k >= tFrom && k <= tTo)) break;
      const A = tr.px(a);
      const B = tr.px(b);
      if (changedShare(A, B) < L.changedShare || structureDistance(A, B) < L.sameStructure) continue;
      // Up to 8 frames between, evenly.
      const mids: number[] = [];
      const span = b - a;
      for (let k = 1; k <= Math.min(8, span - 1); k++) mids.push(a + Math.round((k * span) / (Math.min(8, span - 1) + 1)));
      const fits = mids.map((m) => ({ m, ...mixResidual(A, B, tr.px(m)) }));
      const good = fits.filter((x) => x.residual <= L.residual).length;
      if (good < Math.ceil(fits.length * 0.8)) continue;
      const half = fits.find((x) => x.alpha >= 0.5);
      found = { b, cut: (half ? half.m : Math.round((a + b) / 2)) / FPS };
      break;
    }
    if (found) {
      out.push(Math.round(found.cut * 1000) / 1000);
      a = found.b + 1;
    } else a++;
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
    const wide = mean([f - 2, f - 1, f + 1, f + 2].filter((i) => i > 0 && i < tr.n).map((i) => changedShare(tr.px(i - 1), tr.px(i), L.whipPixel)));
    const whip = pre >= 2 && post >= 2 && busy >= L.whip * baseline && wide >= L.whipShare;
    const smear = (frames: number, shotFrames: number) => clamp(Math.min(frames / FPS, L.whipMaxS, (L.whipMaxShare * shotFrames) / FPS), 0.05, 1);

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
      res.into.whipInS = smear(post + 1, next - f);
      res.outOf.whipOutS = smear(pre, f - prev);
    }
    const dark = Math.min(...range(tr, f - 3, f + 1).map((i) => tr.luma[i]));
    res.kind = flash && whip ? 'flash+whip' : flash ? 'flash' : whip ? 'whip' : dark < 16 && before > 30 ? 'fade' : 'cut';
    return res;
  });
}
