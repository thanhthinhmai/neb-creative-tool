import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg } from '../render/ffmpeg';
import type { QcIssue } from './clipQcTypes';
import { cameraMotionOf } from './cameraMove';
import { shakier, WOBBLE_LIMITS, wobbleOf } from './wobble';

/** How a zoom overshoot's note ends: the auto-fix reads it (autoFix.ts approachFor). */
export const GOES_TOO_FAR = 'it goes too far';

/**
 * Measured clip checks: the motion of our clip against the same stretch of
 * the reference, from frame differences, with no AI looking. They catch what
 * the picture check let through on the Rays clone (run 9f7f78a6), every
 * one of which the user then found by eye:
 *
 *   timing   the action happens at another moment than in the reference (the
 *            turn done early; a pull-back that is over before the reference's
 *            starts) — the distance between where the two clips spend their
 *            motion, in seconds
 *   amount   ours moves far less or far more than the reference
 *   tail     ours is still moving in its last quarter where the reference has
 *            settled (the hanging jersey wobbling back after its turn)
 *   jump     one frame differs from its neighbours far more than motion can
 *            explain (the last frames cutting to another background)
 *   camera   the edges of the frame move where the reference's edges stand
 *            still (a fixed camera that drifts or sways)
 *
 * Thresholds were calibrated on that run's accepted and rejected takes
 * (scripts/check-clip-measure.ts prints the numbers for any run).
 */

export interface MotionTrack {
  /** Seconds from the start of the measured stretch, one per frame difference. */
  t: number[];
  /** Whole frame: mean grey difference to the previous frame, per second. */
  whole: number[];
  /** The left and right 12% of the frame (mostly background). */
  edges: number[];
}

export interface ClipMeasure {
  seconds: number;
  /** A person's shot: bodies move more freely than a camera move, so a wider amount is allowed. */
  person: boolean;
  /** Mean motion, ours ÷ reference (1 = as much). */
  amount: number | null;
  /** How far apart (seconds) the two clips spend their motion; 0 = the same moments. */
  timingS: number | null;
  /** Motion in the last quarter, ours ÷ the reference's mean motion, and the same for the reference. */
  tailOurs: number | null;
  tailRef: number | null;
  /** Frames that jump, with how many times their neighbours' difference, and the share of the picture that changed (jumpShare; absent = not measured). */
  jumps: { atS: number; ratio: number; share?: number }[];
  /** Edge motion per second, ours and the reference's. */
  edgesOurs: number | null;
  edgesRef: number | null;
  /** The reference barely moves here: timing and amount are not judged. */
  stillReference: boolean;
  /** The reference opens with a burst (a drop-in, a whip) that ours does not have: timing is judged after it. */
  missingIntro: boolean;
  /** How much further the subject travels across the frame than in the reference (fraction of the width, + = right). */
  drift: number | null;
  /** How much the picture trembles around its own smooth path (wobble.ts), ours and the reference's; absent = not measured. */
  wobble?: { ours: number; ref: number };
  /** How far the camera closes in over the shot (cameraMove.ts; 0.3 = 30%), ours and the reference's; absent = not measured, or not a steady push in ours. */
  zoom?: { ours: number; ref: number };
  /** The plan asks for a camera that stands still (segments.cameraFixed): too little motion is then a note. */
  plannedStill?: boolean;
}

export const MEASURE_LIMITS = {
  /** Mean whole-frame motion (per second) below which a stretch counts as still. */
  still: 9,
  /**
   * timingS above max(abs, rel × shot): severe; above half of that: minor.
   * rel was 0.12: it marked 5 of the 14 clips of the runs the user accepted
   * (Houston d0094b1d, Dodgers cc8052dc, Valenzuela cc5269cc) red for timing
   * 0.22–0.39 s off on 2–2.7 s shots; at 0.16 every rejected Rays take is still
   * caught (scripts/tune-clip-measure.ts, 2026-11-23).
   */
  timingAbs: 0.22,
  timingRel: 0.16,
  /** amount outside [min, max]: severe. */
  amountMin: 0.45,
  amountMax: 2.2,
  amountMaxPerson: 2.6,
  /** Planned with a still camera, less than this is a frozen clip, severe all the same. */
  amountFrozen: 0.12,
  /** tail: ours above this × the reference's mean while the reference's tail is below refTail. */
  tail: 1.0,
  refTail: 0.5,
  tailMinS: 1.5,
  /** A jump: this many times the median of the 6 frames around it, and above jumpFloor per second. */
  jump: 5,
  jumpFloor: 60,
  /**
   * A jump in less than this share of the picture is something in the shot moving at once (scissors
   * snapping shut: 0.13 and 0.17), not the clip cutting to another picture (0.60–1.00 on every real one
   * of 45 stored takes): a note, the picture check decides from its close look. The Longhorns shot 1
   * was remade three times for its own snip (run b7489480, 2026-12-24).
   */
  jumpShare: 0.25,
  /** Our push goes further than the reference's by more than this, and by this share of it: severe. Georgia, by eye (2026-12-25): 15% for 3%, 57% for 37%, 52% for 29%. */
  zoomOver: 0.1,
  zoomOverRel: 0.45,
  /** Edges: ours above this per second while the reference's edges stay below edgesStill. */
  edges: 14,
  edgesStill: 5,
  /** The subject ends this much further across the frame than the reference's (fraction of the width). */
  drift: 0.1,
  /**
   * Drift is judged only against a reference whose camera stands still (its edges below
   * this per second). When the reference zooms or is handheld, the centre of edges moves
   * with where the zoom aims, not with a drifting camera: the Rays push-in (reference
   * edges 108/s) measured 15–43% "drift" on 18 of 19 takes in all three arms, the best-
   * judged take included, and the app spent 8 takes chasing it (QC arena 2026-11-15).
   * Still references (edges ≈5/s) keep the check: their drifts were real sways.
   */
  driftRefMoving: 30,
} as const;

const mean = (a: number[]) => (a.length ? a.reduce((n, v) => n + v, 0) / a.length : 0);
const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

function parse(text: string): { t: number[]; v: number[] } {
  const t: number[] = [];
  const v: number[] = [];
  let at: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const pts = /pts_time:([\d.]+)/.exec(line);
    if (pts) at = Number(pts[1]);
    const y = /YAVG=([\d.]+)/.exec(line);
    if (y && at != null) {
      t.push(at);
      v.push(Number(y[1]));
      at = null;
    }
  }
  return { t, v };
}

/** Frame differences of [fromS, fromS + seconds) at the file's own frame rate, whole frame and edges. */
export async function motionTrack(file: string, fromS: number, seconds: number): Promise<MotionTrack | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-measure-'));
  try {
    const stat = (out: string) => `tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=${out}`;
    await ffmpeg(
      [
        '-ss', Math.max(0, fromS).toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-an',
        '-filter_complex',
        `[0:v]setpts=PTS-STARTPTS,scale=180:-2,format=gray,split=3[a][l][r];[a]${stat('w.txt')}[ao];` +
          `[l]crop=floor(iw*0.12):ih:0:0[l2];[r]crop=floor(iw*0.12):ih:iw-floor(iw*0.12):0[r2];[l2][r2]hstack,${stat('e.txt')}[eo]`,
        '-map', '[ao]', '-f', 'null', '-', '-map', '[eo]', '-f', 'null', '-',
      ],
      { cwd: dir },
    );
    const w = parse(await readFile(path.join(dir, 'w.txt'), 'utf8'));
    const e = parse(await readFile(path.join(dir, 'e.txt'), 'utf8'));
    if (w.v.length < 3) return null;
    // Per second, so clips at 24 and 30 fps compare: a difference over 1/24 s is larger than over 1/30 s.
    const dt = (i: number, t: number[]) => Math.max(1 / 120, i > 0 ? t[i] - t[i - 1] : t.length > 1 ? t[1] - t[0] : 1 / 30);
    const n = Math.min(w.v.length, e.v.length || w.v.length);
    const out: MotionTrack = { t: [], whole: [], edges: [] };
    for (let i = 0; i < n; i++) {
      const d = dt(i, w.t);
      out.t.push(w.t[i]);
      out.whole.push(w.v[i] / d);
      out.edges.push(e.v.length ? e.v[i] / d : 0);
    }
    return out;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Mean of `values` over `bins` equal stretches of [0, seconds). */
function binned(t: number[], values: number[], seconds: number, bins: number): number[] {
  const sum = new Array(bins).fill(0);
  const cnt = new Array(bins).fill(0);
  for (let i = 0; i < t.length; i++) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((t[i] / seconds) * bins)));
    sum[b] += values[i];
    cnt[b]++;
  }
  // An empty bin (a low frame rate) takes its neighbour's value.
  const out = sum.map((s, i) => (cnt[i] ? s / cnt[i] : NaN));
  for (let i = 0; i < bins; i++) if (Number.isNaN(out[i])) out[i] = out[i - 1] ?? out.find((v) => !Number.isNaN(v)) ?? 0;
  return out;
}

/** Earth mover's distance between two motion profiles, in seconds. */
function timingDistance(a: number[], b: number[], seconds: number): number {
  const sa = a.reduce((n, v) => n + v, 0);
  const sb = b.reduce((n, v) => n + v, 0);
  if (!(sa > 0) || !(sb > 0)) return 0;
  let ca = 0;
  let cb = 0;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    ca += a[i] / sa;
    cb += b[i] / sb;
    d += Math.abs(ca - cb);
  }
  return (d / a.length) * seconds;
}

/** Frames whose difference is many times that of the frames around them. */
export function jumpsOf(track: MotionTrack): { atS: number; ratio: number }[] {
  const v = track.whole;
  const out: { atS: number; ratio: number }[] = [];
  for (let i = 1; i < v.length; i++) {
    const around = [...v.slice(Math.max(0, i - 3), i), ...v.slice(i + 1, i + 4)];
    const base = Math.max(median(around), 4);
    const ratio = v[i] / base;
    if (ratio >= MEASURE_LIMITS.jump && v[i] >= MEASURE_LIMITS.jumpFloor) out.push({ atS: Math.round(track.t[i] * 100) / 100, ratio: Math.round(ratio * 10) / 10 });
  }
  return out;
}

/**
 * One stray frame: the picture jumps into a frame and straight out of it, with
 * calm frames on both sides — A A X B B, a frame left over at a cut, or a
 * video model's burst on a clip's first frame. Inside a shot jumpsOf already
 * reports both jumps; at a cut it lets every jump through, so this is what
 * catches a stray frame there (the fframes pop detector's "flash", for the
 * whole picture). A whip or a flash transition changes several frames running
 * and is not one. `atS` is the stray frame's time.
 */
export function flashFramesOf(track: MotionTrack): { atS: number; ratio: number }[] {
  const v = track.whole;
  const out: { atS: number; ratio: number }[] = [];
  for (let i = 1; i + 1 < v.length; i++) {
    const pair = Math.min(v[i], v[i + 1]);
    if (pair < MEASURE_LIMITS.jumpFloor) continue;
    const around = [...v.slice(Math.max(0, i - 4), i), ...v.slice(i + 2, i + 6)];
    if (!around.length) continue;
    const base = Math.max(median(around), 4);
    if (pair < MEASURE_LIMITS.jump * base) continue;
    // Above every frame around it, not only the median: the middle of a whip,
    // or low-frame-rate footage doubled to 30 fps (203, 4, 185, 4, 208, 231, 8 —
    // one undoubled frame makes two jumps running), has jumps as large nearby.
    if (Math.max(...around) * 3 > pair) continue;
    out.push({ atS: Math.round(track.t[i] * 100) / 100, ratio: Math.round((pair / base) * 10) / 10 });
  }
  return out;
}

const BINS = 16;

/**
 * Where the subject sits across the frame over time: the centre of the edge
 * energy per column (a plain studio backdrop has none; a person or a jersey
 * has a lot), as a fraction of the width, `samples` times over the stretch.
 */
export async function positionTrack(file: string, fromS: number, seconds: number, samples = 12): Promise<number[] | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-pos-'));
  try {
    const fps = Math.max(1, samples / Math.max(seconds, 0.1));
    await ffmpeg(
      ['-ss', Math.max(0, fromS).toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-an', '-vf',
        `fps=${fps.toFixed(3)},scale=256:-2,format=gray,edgedetect=low=0.08:high=0.2,scale=64:1:flags=area,format=gray`, '-f', 'rawvideo', 'p.raw'],
      { cwd: dir },
    );
    const raw = await readFile(path.join(dir, 'p.raw'));
    const out: number[] = [];
    for (let off = 0; off + 64 <= raw.length; off += 64) {
      let sum = 0;
      let wsum = 0;
      for (let x = 0; x < 64; x++) {
        sum += raw[off + x];
        wsum += raw[off + x] * (x + 0.5);
      }
      out.push(sum > 0 ? wsum / sum / 64 : 0.5);
    }
    return out.length >= 2 ? out : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * How much of the picture changes at a jump: the share of the coarse grid's cells
 * (48×84 grey, 6×6 cells) that differ from the frame before by 4 levels or more, at
 * the frame of the biggest change within 0.05 s of `atS`. Null when it cannot be read.
 */
export async function jumpShare(file: string, atS: number): Promise<number | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-jump-'));
  try {
    const from = Math.max(0, atS - 0.1);
    await ffmpeg(['-ss', from.toFixed(3), '-t', '0.2', '-i', file, '-an', '-vf', `scale=${GW}:${GH}:flags=area,format=gray`, '-f', 'rawvideo', 'j.raw'], { cwd: dir });
    const raw = await readFile(path.join(dir, 'j.raw'));
    const size = GW * GH;
    const cells = (GW / CELL) * (GH / CELL);
    let top = -1;
    let share: number | null = null;
    for (let i = 1; (i + 1) * size <= raw.length; i++) {
      let sum = 0;
      let moved = 0;
      for (let c = 0; c < cells; c++) {
        const d = cellDifference(raw, (i - 1) * size, i * size, c);
        sum += d;
        if (d >= 4) moved++;
      }
      if (sum > top) {
        top = sum;
        share = Math.round((moved / cells) * 100) / 100;
      }
    }
    return share;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Whether the whole picture changes at once near `atS` (±0.3 s) — a light switched on: one frame,
 * at 30 a second, in which a fifth of the cells change and several times as many as in the frames
 * around it. For the reference: jumpsOf cannot read one whose frames are doubled (60 fps).
 */
export async function jumpsNear(file: string, atS: number): Promise<boolean> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ref-jump-'));
  try {
    await ffmpeg(['-ss', Math.max(0, atS - 0.3).toFixed(3), '-t', '0.6', '-i', file, '-an', '-vf', `fps=30,scale=${GW}:${GH}:flags=area,format=gray`, '-f', 'rawvideo', 'j.raw'], { cwd: dir });
    const raw = await readFile(path.join(dir, 'j.raw'));
    const size = GW * GH;
    const cells = (GW / CELL) * (GH / CELL);
    const shares: number[] = [];
    for (let i = 1; (i + 1) * size <= raw.length; i++) {
      let moved = 0;
      for (let c = 0; c < cells; c++) if (cellDifference(raw, (i - 1) * size, i * size, c) >= 4) moved++;
      shares.push(moved / cells);
    }
    return shares.length > 4 && Math.max(...shares) >= 0.2 && Math.max(...shares) >= 4 * Math.max(0.02, median(shares));
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** How far the subject travels across the frame from the first sixth to the last sixth (fraction of the width, + = right). */
function travel(p: number[]): number {
  const k = Math.max(1, Math.round(p.length / 6));
  return mean(p.slice(-k)) - mean(p.slice(0, k));
}

/** The transition the app puts on a fitted clip's edges (post.whipInS / flashInS …), seconds at each end. */
export interface AppTransition {
  inS: number;
  outS: number;
}

/**
 * Measure our clip (fitted to the shot) against the reference's stretch
 * [startS, startS + seconds). The last 0.05 s is left out of both: the
 * reference's last frame there can already be the next shot, and its cut read
 * as a "jump" hid the background jump at the end of a Rays take.
 */
export async function measureClip(
  file: string,
  seconds: number,
  ref: { file: string; startS: number } | null,
  opts: {
    person?: boolean;
    transition?: AppTransition | null;
    plannedStill?: boolean;
    /** Our shot starts with the product in place, which the reference reaches this many seconds in (video.ts settledStart): compared from there. */
    settledS?: number | null;
  } = {},
): Promise<ClipMeasure | null> {
  const span = Math.max(0.3, seconds - 0.05);
  const ours = await motionTrack(file, 0, span);
  if (!ours) return null;
  const theirs = ref ? await motionTrack(ref.file, ref.startS, span) : null;
  const settled = theirs && opts.settledS ? Math.min(opts.settledS, span / 2) : 0;
  const res = compareTracks(tail(ours, settled), theirs && tail(theirs, settled), span - settled, opts);
  // Jumps count over the whole clip, the part before the product settles too.
  if (settled) {
    res.seconds = span;
    res.jumps = compareTracks(ours, theirs, span, opts).jumps;
  }
  // The app's own whip or flash at the shot's edges is not the clip jumping (Longhorns shot 1: "jumps at 3.07s" was its whip-out).
  const { inS, outS } = opts.transition ?? { inS: 0, outS: 0 };
  res.jumps = res.jumps.filter((j) => !(inS > 0 && j.atS <= inS + 0.05) && !(outS > 0 && j.atS >= seconds - outS - 0.05));
  for (const j of res.jumps.slice(0, 4)) {
    const share = await jumpShare(file, j.atS);
    if (share != null) j.share = share;
  }
  if (ref) {
    const [pa, pb] = await Promise.all([positionTrack(file, settled, span - settled), positionTrack(ref.file, ref.startS + settled, span - settled)]);
    // The app's own transition at the edges is not the clip trembling.
    const from = Math.max(inS, settled);
    const inner = span - from - outS;
    const [wa, wb] = await Promise.all([wobbleOf(file, from, inner), wobbleOf(ref.file, ref.startS + from, inner)]);
    if (wa != null && wb != null) res.wobble = { ours: wa, ref: wb };
    if (!opts.person) {
      const [ca, cb] = [await cameraMotionOf(file, from, span - outS).catch(() => null), await cameraMotionOf(ref.file, ref.startS + from, ref.startS + span - outS).catch(() => null)];
      if (ca?.kind === 'push-in' && cb) res.zoom = { ours: ca.zoom, ref: cb.zoom };
    }
    if (pa && pb) res.drift = Math.round((travel(pa) - travel(pb)) * 1000) / 1000;
  }
  return res;
}

/** A track from `fromS` on, its clock starting again at 0. */
function tail(tr: MotionTrack, fromS: number): MotionTrack {
  const k = fromS > 0 ? tr.t.findIndex((t) => t >= fromS) : 0;
  return k > 0 ? { t: tr.t.slice(k).map((t) => t - fromS), whole: tr.whole.slice(k), edges: tr.edges.slice(k) } : tr;
}

export function compareTracks(ours: MotionTrack, theirs: MotionTrack | null, seconds: number, opts: { person?: boolean; plannedStill?: boolean } = {}): ClipMeasure {
  const L = MEASURE_LIMITS;
  const jumps = jumpsOf(ours).filter((j) => {
    // The reference has its own jump near there (a real flash or a whip): not ours to fix.
    if (!theirs) return true;
    return !jumpsOf(theirs).some((r) => Math.abs(r.atS - j.atS) < 0.25);
  });
  const res: ClipMeasure = {
    seconds,
    person: Boolean(opts.person),
    amount: null,
    timingS: null,
    tailOurs: null,
    tailRef: null,
    jumps,
    edgesOurs: Math.round(mean(ours.edges) * 10) / 10,
    edgesRef: null,
    stillReference: false,
    missingIntro: false,
    drift: null,
    ...(opts.plannedStill ? { plannedStill: true } : {}),
  };
  if (!theirs) return res;
  // Jumps are counted above; they would also swamp the motion profile.
  const clean = (tr: MotionTrack) => {
    const cap = Math.max(median(tr.whole) * L.jump, L.jumpFloor);
    return tr.whole.map((v) => Math.min(v, cap));
  };
  let a = binned(ours.t, clean(ours), seconds, BINS);
  let b = binned(theirs.t, clean(theirs), seconds, BINS);
  let span = seconds;
  // An opening burst in the reference only (the garment dropping into frame in
  // its first 0.4 s) outweighs everything after it and hides the shot's real
  // beat. When ours has no burst anywhere in its first 40%, it is reported on
  // its own and the timing is compared after it. A shot that OPENS with its
  // action (a fast pull-back) has that burst in ours too, a little later: kept.
  const intro = Math.min(Math.round(BINS / 4), Math.max(1, Math.round((0.45 / seconds) * BINS)));
  const rest = (x: number[]) => Math.max(median(x.slice(intro)), 1);
  const refBurst = mean(b.slice(0, intro)) / rest(b);
  const ourBurst = Math.max(...a.slice(0, Math.round(BINS * 0.4))) / rest(a);
  if (refBurst > 2.5 && ourBurst < 1.6) {
    res.missingIntro = true;
    a = a.slice(intro);
    b = b.slice(intro);
    span = seconds * (a.length / BINS);
  }
  const ma = mean(a);
  const mb = mean(b);
  res.edgesRef = Math.round(mean(theirs.edges) * 10) / 10;
  res.stillReference = mb < L.still;
  res.amount = mb > 0 ? Math.round((ma / mb) * 100) / 100 : null;
  res.timingS = Math.round(timingDistance(a, b, span) * 100) / 100;
  const tail = (x: number[]) => mean(x.slice(Math.floor(x.length * 0.75)));
  if (mb > 0) {
    res.tailOurs = Math.round((tail(a) / mb) * 100) / 100;
    res.tailRef = Math.round((tail(b) / mb) * 100) / 100;
  }
  return res;
}

/** A moment where one area of the clip changes far more than the rest of the picture (localChanges). */
export interface LocalChange {
  atS: number;
  /** The area, as fractions of the frame. */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** How many times the area's usual change. */
  score: number;
  /**
   * What the area does on the next frame (the fframes pop detector's split):
   * flash — it changes for one frame and goes back to how it was; step — it
   * changes and then stays (something appeared, vanished or swapped places);
   * change — it keeps changing (fast movement).
   */
  kind: 'flash' | 'step' | 'change';
}

/** The detection grid: frames are read at GW×GH grey, in CELL×CELL cells. */
const GW = 48;
const GH = 84;
const CELL = 6;
export const LOCAL_LIMITS = {
  /** A cell's change this many times its usual change around that moment… */
  spike: 5,
  /** …and at least this much (mean grey difference, 0–255)… */
  floor: 14,
  /** …and this many times the whole frame's change at that moment (a cut or a whip moves everything: frame_jump's job). */
  overFrame: 3,
  /** Moments kept at most, and how far apart. */
  max: 3,
  apartS: 0.3,
  /**
   * The area's kind (LocalChange.kind), as shares of the change that was marked:
   * the frame after differs from the frame before by at most `back` (it went
   * back: a flash, when the next frame changes again by at least `again`); the
   * next frame changes by at most `settled` (it stayed: a step).
   */
  back: 0.35,
  again: 0.5,
  settled: 0.25,
} as const;

/** A flash, a step or a plain change, from the area's change into the frame, out of it, and across both. */
export function changeKind(into: number, outOf: number, across: number): LocalChange['kind'] {
  const L = LOCAL_LIMITS;
  if (outOf >= L.again * into && across <= L.back * into) return 'flash';
  if (outOf <= L.settled * into && across > L.back * into) return 'step';
  return 'change';
}

/** Mean grey difference of one detection cell between the frames starting at offsets `a` and `b` of `raw`. */
function cellDifference(raw: Buffer, a: number, b: number, cell: number): number {
  const cols = GW / CELL;
  const x0 = (cell % cols) * CELL;
  const y0 = Math.floor(cell / cols) * CELL;
  let sum = 0;
  for (let y = y0; y < y0 + CELL; y++) for (let x = x0; x < x0 + CELL; x++) sum += Math.abs(raw[b + y * GW + x] - raw[a + y * GW + x]);
  return sum / (CELL * CELL);
}

/**
 * The glitches that fall between the 12 moments the picture check sees:
 * every frame of the clip, on a coarse grid, and the moments where one area
 * changes suddenly while the rest of the picture does not (a finger popping
 * in, lettering redrawing for two frames, a flash on the patch). Not judged
 * here: the clip check crops these moments at full size and Claude decides
 * (lib/social/clipQc.ts changesSheet). The last 0.05 s is left out (the cut).
 */
export async function localChanges(file: string, seconds: number): Promise<LocalChange[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clip-local-'));
  try {
    const span = Math.max(0.3, seconds - 0.05);
    await ffmpeg(['-t', span.toFixed(3), '-i', file, '-an', '-vf', `scale=${GW}:${GH}:flags=area,format=gray`, '-f', 'rawvideo', 'g.raw'], { cwd: dir });
    const raw = await readFile(path.join(dir, 'g.raw'));
    const size = GW * GH;
    const n = Math.floor(raw.length / size);
    if (n < 8) return [];
    const cols = GW / CELL;
    const rows = GH / CELL;
    const cells = cols * rows;
    // d[i][c]: mean difference of cell c between frame i-1 and frame i; g[i]: the whole frame's.
    const d: Float32Array[] = [new Float32Array(cells)];
    const g: number[] = [0];
    for (let i = 1; i < n; i++) {
      const a = (i - 1) * size;
      const b = i * size;
      const row = new Float32Array(cells);
      let total = 0;
      for (let y = 0; y < GH; y++) {
        for (let x = 0; x < GW; x++) {
          const v = Math.abs(raw[b + y * GW + x] - raw[a + y * GW + x]);
          row[Math.floor(y / CELL) * cols + Math.floor(x / CELL)] += v;
          total += v;
        }
      }
      for (let c = 0; c < cells; c++) row[c] /= CELL * CELL;
      d.push(row);
      g.push(total / size);
    }
    const L = LOCAL_LIMITS;
    const found: LocalChange[] = [];
    for (let i = 1; i < n; i++) {
      let best = -1;
      let bestScore = 0;
      const hot: number[] = [];
      for (let c = 0; c < cells; c++) {
        const v = d[i][c];
        if (v < L.floor || v < L.overFrame * Math.max(g[i], 1)) continue;
        const around: number[] = [];
        for (let j = Math.max(1, i - 6); j <= Math.min(n - 1, i + 6); j++) if (Math.abs(j - i) > 1) around.push(d[j][c]);
        const base = Math.max(median(around), 2.5);
        const score = v / base;
        if (score < L.spike) continue;
        hot.push(c);
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      if (best < 0) continue;
      // The area: the hot cells next to the best one (within 2 cells).
      const bx = best % cols;
      const by = Math.floor(best / cols);
      const near = hot.filter((c) => Math.abs((c % cols) - bx) <= 2 && Math.abs(Math.floor(c / cols) - by) <= 2);
      const xs = near.map((c) => c % cols);
      const ys = near.map((c) => Math.floor(c / cols));
      // The area into this frame, out of it, and from the frame before to the frame after.
      const mean = (f: (c: number) => number) => near.reduce((s, c) => s + f(c), 0) / near.length;
      const kind =
        i + 1 < n
          ? changeKind(
              mean((c) => d[i][c]),
              mean((c) => d[i + 1][c]),
              mean((c) => cellDifference(raw, (i - 1) * size, (i + 1) * size, c)),
            )
          : 'change';
      found.push({
        atS: Math.round(((i / n) * span) * 100) / 100,
        box: { x0: Math.min(...xs) / cols, y0: Math.min(...ys) / rows, x1: (Math.max(...xs) + 1) / cols, y1: (Math.max(...ys) + 1) / rows },
        score: Math.round(bestScore * 10) / 10,
        kind,
      });
    }
    const kept: LocalChange[] = [];
    for (const f of found.sort((a, b) => b.score - a.score)) {
      if (kept.length >= L.max) break;
      if (kept.some((k) => Math.abs(k.atS - f.atS) < L.apartS)) continue;
      kept.push(f);
    }
    return kept.sort((a, b) => a.atS - b.atS);
  } catch {
    return [];
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The picture check judges motion from 12 small tiles of a sped-up clip; the
 * measurement reads every frame. When Claude reports a motion, timing or camera
 * fault where the measured motion follows the reference closely, the two
 * disagree, and a vision model can name evidence that is not there (rea-video's
 * finding, eval/RESULTS.md). Such a finding is marked disputed: still shown,
 * with the numbers, but not remade by itself.
 *
 * "Follows closely" is stricter than "no measured fault": amount within
 * CLOSE.amount, timing within half the timing limit, no measured motion fault,
 * and — for a camera finding, which may be about direction — the subject's
 * travel across the frame within half the drift limit (a direction the numbers
 * cannot see is left alone when drift was not measured). A still reference
 * gives no amount or timing to go by: nothing is disputed against it.
 */
/**
 * Only the camera's path can be disputed: it is what amount, edges and travel
 * measure. "The hands never slide down to the hem" (motion_mismatch) and "the
 * hand lets go at moment 9" (timing_mismatch) are about which action happens
 * and when, which the same amount of motion at the same moments can hide —
 * replaying the rule on 82 stored checks disputed five such real faults when
 * those kinds were included (2026-11-23).
 */
const DISPUTABLE = new Set(['camera_mismatch']);
const CLOSE = { amountMin: 0.7, amountMax: 1.45 } as const;

export function disputeIssues<T extends QcIssue>(picture: T[], m: ClipMeasure | null): T[] {
  if (!m || m.stillReference || m.amount == null || m.timingS == null) return picture;
  const L = MEASURE_LIMITS;
  const limit = Math.max(L.timingAbs, L.timingRel * m.seconds);
  const measuredFault = measureIssues(m).some((i) => DISPUTABLE.has(i.kind) && i.kind !== 'other');
  const close = !measuredFault && m.amount >= CLOSE.amountMin && m.amount <= CLOSE.amountMax && m.timingS <= limit / 2;
  if (!close) return picture;
  const travelClose = m.drift != null && Math.abs(m.drift) <= L.drift / 2;
  const numbers = `amount ${m.amount}×, timing ${m.timingS.toFixed(2)}s apart${m.drift != null ? `, travel ${Math.round(m.drift * 100)}% of the width` : ''}`;
  return picture.map((i) => {
    if (!DISPUTABLE.has(i.kind) || i.disputed) return i;
    if (i.kind === 'camera_mismatch' && !travelClose) return i;
    return { ...i, disputed: true, note: `${i.note} — disputed: the measured motion follows the reference (${numbers}); look before remaking` };
  });
}

/** The measured faults as QC issues (the same list the picture check fills). */
/** The limits as a type: the ones in force, or others being tried (scripts/tune-clip-measure.ts). */
export type MeasureLimits = { [K in keyof typeof MEASURE_LIMITS]: number };

export function measureIssues(m: ClipMeasure, L: MeasureLimits = MEASURE_LIMITS): QcIssue[] {
  const out: QcIssue[] = [];
  // Kind "other": reported, not chased by the auto-fix (no clip model draws the creator's drop-in).
  if (m.missingIntro) out.push({ kind: 'other', severity: 'minor', note: 'the reference opens with a quick move into frame (a drop-in) that ours does not have', atS: 0 });
  if (m.drift != null && Math.abs(m.drift) > L.drift) {
    const note = `the subject drifts ${Math.round(Math.abs(m.drift) * 100)}% of the width to the ${m.drift > 0 ? 'right' : 'left'} over the shot, unlike the reference`;
    // The reference's own camera moves (a zoom, a handheld rise): reported, not chased.
    if (m.edgesRef != null && m.edgesRef > L.driftRefMoving) out.push({ kind: 'other', severity: 'minor', note: `${note} (the reference's camera moves too, so this is only a note)`, atS: null });
    else out.push({ kind: 'camera_mismatch', severity: 'severe', note, atS: null });
  }
  // Reported, not chased: hands and a turning product count in it too, and remaking a shaky clip again and again is not the cure.
  if (m.wobble && shakier(m.wobble.ours, m.wobble.ref)) {
    out.push({ kind: 'other', severity: 'minor', note: `the picture trembles more than the reference (${m.wobble.ours} against ${m.wobble.ref}; at most ${WOBBLE_LIMITS.ratio}×)`, atS: null });
  }
  if (m.zoom) {
    const theirs = Math.max(0, m.zoom.ref);
    if (m.zoom.ours - theirs > Math.max(L.zoomOver, L.zoomOverRel * theirs)) {
      out.push({ kind: 'camera_mismatch', severity: 'severe', note: `the camera closes in ${Math.round(m.zoom.ours * 100)}% where the reference does ${Math.round(theirs * 100)}%: ${GOES_TOO_FAR}`, atS: null });
    }
  }
  const small = m.jumps.filter((j) => j.share != null && j.share < L.jumpShare);
  for (const j of small.slice(0, 1)) {
    out.push({ kind: 'other', severity: 'minor', note: `one area changes at once at ${j.atS.toFixed(2)}s (${Math.round((j.share ?? 0) * 100)}% of the picture): fine when it is the shot's own action`, atS: j.atS });
  }
  for (const j of m.jumps.filter((x) => !small.includes(x)).slice(0, 2)) {
    out.push({ kind: 'frame_jump', severity: 'severe', note: `the picture jumps at ${j.atS.toFixed(2)}s (that frame changes ${j.ratio}× more than the frames around it)`, atS: j.atS });
  }
  if (m.stillReference) {
    if (m.edgesRef != null && m.edgesOurs != null && m.edgesRef < L.edgesStill && m.edgesOurs > L.edges * 1.5) {
      out.push({ kind: 'camera_mismatch', severity: 'severe', note: `the background moves (edges ${m.edgesOurs}/s) where the reference stands still (${m.edgesRef}/s)`, atS: null });
    }
    return out;
  }
  const limit = Math.max(L.timingAbs, L.timingRel * m.seconds);
  if (m.timingS != null && m.timingS > limit / 2) {
    out.push({
      kind: 'timing_mismatch',
      severity: m.timingS > limit ? 'severe' : 'minor',
      note: `the motion happens at other moments than in the reference (${m.timingS.toFixed(2)}s apart; at most ${limit.toFixed(2)}s)`,
      atS: null,
    });
  }
  const max = m.person ? L.amountMaxPerson : L.amountMax;
  if (m.amount != null && (m.amount < L.amountMin || m.amount > max)) {
    // The plan leaves out the reference's hand-held sway: less motion is what was asked for, and whether
    // the shot's action happened is the picture check's to say (a tram that glided in was remade for it, 2026-12-25).
    if (m.plannedStill && m.amount < L.amountMin && m.amount >= L.amountFrozen) out.push({ kind: 'other', severity: 'minor', note: `moves ${m.amount}× as much as the reference: the plan keeps the camera still, so this is only a note`, atS: null });
    else out.push({ kind: 'camera_mismatch', severity: 'severe', note: `moves ${m.amount}× as much as the reference (allowed ${L.amountMin}–${max}×)`, atS: null });
  }
  // Under 1.5 s the last quarter is a handful of frames: noise, not a settled end (Rays shot 2, 0.9 s, accepted).
  if (m.seconds >= L.tailMinS && m.tailOurs != null && m.tailRef != null && m.tailRef < L.refTail && m.tailOurs > L.tail) {
    out.push({
      kind: 'motion_mismatch',
      severity: 'severe',
      note: `still moving in its last quarter (${m.tailOurs}× the reference's mean) where the reference has settled (${m.tailRef}×)`,
      atS: Math.round(m.seconds * 0.85 * 100) / 100,
    });
  }
  if (m.edgesRef != null && m.edgesOurs != null && m.edgesRef < L.edgesStill && m.edgesOurs > L.edges) {
    out.push({ kind: 'camera_mismatch', severity: 'severe', note: `the background moves (edges ${m.edgesOurs}/s) where the reference's camera stands still (${m.edgesRef}/s)`, atS: null });
  }
  return out;
}
