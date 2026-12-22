import type { segments } from '../db/schema';
import { probeDuration } from '../render/ffmpeg';
import { localPath } from '../storage';
import { compareTracks, measureIssues, MEASURE_LIMITS, motionTrack, type ClipMeasure, type MotionTrack } from './clipMeasure';
import { RECUT_SPEED, type QcIssue } from './clipQcTypes';

/**
 * The free fix before any regeneration: find the stretch of the vendor's clip
 * (segments.rawVideoUrl) whose motion, squeezed into the shot, follows the
 * reference best — what was done by hand on the Rays clone (shot 2: seconds
 * 1.6–2.7 of the 8 s clip instead of all of it; shot 4: the turn without the
 * wobble and the jump at the end). Measured only (lib/social/clipMeasure.ts):
 * the vendor's clip is read once, each candidate stretch is its motion track
 * re-timed, so hundreds of stretches cost one ffmpeg pass. The winner is then
 * cut for real and measured again before it is used (lib/queue/autoFix.ts).
 */

type Seg = typeof segments.$inferSelect;

export interface WindowPick {
  fromS: number;
  toS: number;
  speed: number;
  score: number;
  issues: QcIssue[];
  measure: ClipMeasure;
  /** The score of the stretch the shot uses now. */
  currentScore: number;
  /** Re-timed inside fromS–toS (ClipPost.warp) rather than played at one speed. */
  warp?: [number, number][];
}

/**
 * Re-timing (dynamic time warping), after rea-video's warp_map
 * (github.com/JuneYaooo/rea-video, rea_video/remake.py, Apache-2.0): a stretch
 * played at one speed keeps the vendor's own rhythm — Veo holds still for its
 * first second and then turns fast, where the reference turns evenly. Warping
 * plays the stretch faster where it dawdles and slower where it rushes, so its
 * moves land where the reference's do. Still free: the same vendor clip, cut
 * again. Worked on a grid of GRID frames a second.
 */
const GRID = 30;
/** What a step away from the stretch's mean speed costs, against matching the motion better (rea-video: 0.04). */
const WARP_STEP_COST = 0.04;
/** A re-timing is kept only when it scores this much better than the same stretch at one speed. */
const WARP_GAIN = 0.3;
/**
 * A held frame costs this on top of the speed penalty, and at most MAX_HOLD
 * run together: a 1.2 s freeze at the start of the Longhorns shot 1 warp
 * played as a stutter (two frame jumps when it let go), unlike rea-video's
 * remakes, which allow long holds.
 */
const HOLD_COST = 0.15;
const MAX_HOLD = 2;
/** A stretch is re-timed only when it plays at least this fast on average (it has frames to spare). */
const MIN_RATE = 1.05;
/** Knots keep the path within this many grid frames: fewer knots, smoother changes of speed. */
const KNOT_TOLERANCE = 2;
/**
 * The predicted motion of a re-timed stretch adds up the differences of the
 * frames it skips, which reads a little more than the real difference across
 * them (Navy shot 3: 0.49× predicted, 0.44× rendered). A warp is kept only
 * with its amount this far inside the limits.
 */
const WARP_AMOUNT_MARGIN = 1.12;

/** A motion track on the grid: per-second rates, one per 1/GRID s from 0, an empty cell taking its neighbour's. */
function onGrid(track: MotionTrack, seconds: number): { whole: number[]; edges: number[] } {
  const n = Math.max(1, Math.floor(seconds * GRID));
  const sw = new Array(n).fill(0);
  const se = new Array(n).fill(0);
  const cnt = new Array(n).fill(0);
  for (let i = 0; i < track.t.length; i++) {
    const j = Math.floor(track.t[i] * GRID);
    if (j < 0 || j >= n) continue;
    sw[j] += track.whole[i];
    se[j] += track.edges[i];
    cnt[j]++;
  }
  const whole: number[] = [];
  const edges: number[] = [];
  let lw = NaN;
  let le = NaN;
  for (let j = 0; j < n; j++) {
    if (cnt[j]) {
      lw = sw[j] / cnt[j];
      le = se[j] / cnt[j];
    }
    whole.push(lw);
    edges.push(le);
  }
  // Leading empty cells take the first value.
  const fw = whole.find((v) => !Number.isNaN(v)) ?? 0;
  const fe = edges.find((v) => !Number.isNaN(v)) ?? 0;
  return { whole: whole.map((v) => (Number.isNaN(v) ? fw : v)), edges: edges.map((v) => (Number.isNaN(v) ? fe : v)) };
}

/** 0–1 of its largest value, jumps capped and lightly smoothed: the shape DTW lines up. Null when it barely moves. */
function curve(v: number[]): number[] | null {
  if (v.length < 3) return null;
  const sorted = [...v].sort((a, b) => a - b);
  const cap = Math.max(sorted[Math.floor(sorted.length / 2)] * MEASURE_LIMITS.jump, MEASURE_LIMITS.jumpFloor);
  const c = v.map((x) => Math.min(x, cap));
  const s = c.map((_, i) => (c[Math.max(0, i - 1)] + c[i] + c[Math.min(c.length - 1, i + 1)]) / 3);
  const top = Math.max(...s);
  return top >= MEASURE_LIMITS.still / 3 ? s.map((x) => x / top) : null;
}

/**
 * For each of the n frames of the shot, the grid frame of the vendor clip to show:
 * a rising path from `a` to `b`, each step kMin–kMax clip frames, cheapest in
 * motion mismatch plus the speed penalty. Null when no such path exists.
 */
function warpPath(ref: number[], gen: number[], a: number, b: number, person: boolean): number[] | null {
  const n = ref.length;
  if (n < 4 || b - a < 2) return null;
  const r = (b - a) / (n - 1);
  // Never slower than the vendor clip: a slowed or held stretch repeats frames, and a repeated
  // frame next to fast motion played as a stutter (frame jumps on 7 of 17 re-timed takes, dev
  // runs 2026-11-23). So a stretch is only ever played faster where it dawdles.
  if (r < MIN_RATE) return null;
  // A person stays near an even pace (a body sped up 3× in one beat reads as fast-forward).
  const kMax = Math.max(Math.ceil(r) + 1, Math.ceil(r * (person ? 1.5 : 2)));
  const kMin = Math.max(1, Math.floor(r * (person ? 0.6 : 0.4)));
  const w = b - a + 1;
  const INF = 1e18;
  const H = MAX_HOLD + 1;
  // D[h * w + j]: cheapest path to clip frame a+j at this shot frame, ending in h held frames in a row.
  let D = new Float64Array(H * w).fill(INF);
  const back: Int8Array[] = [new Int8Array(H * w)];
  const backH: Int8Array[] = [new Int8Array(H * w)];
  D[0] = Math.abs(ref[0] - gen[a]);
  for (let i = 1; i < n; i++) {
    const next = new Float64Array(H * w).fill(INF);
    const arg = new Int8Array(H * w);
    const argH = new Int8Array(H * w);
    for (let j = 0; j < w; j++) {
      const cost = Math.abs(ref[i] - gen[a + j]);
      for (let h = 0; h < H; h++) {
        let best = INF;
        let bk = 0;
        let bh = 0;
        if (h > 0) {
          // A hold: same clip frame, one more held frame in a row.
          if (kMin === 0) {
            const c = D[(h - 1) * w + j] + WARP_STEP_COST * r * r + HOLD_COST;
            if (c < best) [best, bk, bh] = [c, 0, h - 1];
          }
        } else {
          for (let k = Math.max(1, kMin); k <= kMax && k <= j; k++) {
            const step = WARP_STEP_COST * (k - r) * (k - r);
            for (let ph = 0; ph < H; ph++) {
              const c = D[ph * w + j - k] + step;
              if (c < best) [best, bk, bh] = [c, k, ph];
            }
          }
        }
        if (best < INF) {
          next[h * w + j] = best + cost;
          arg[h * w + j] = bk;
          argH[h * w + j] = bh;
        }
      }
    }
    D = next;
    back.push(arg);
    backH.push(argH);
  }
  let h = 0;
  for (let k = 1; k < H; k++) if (D[k * w + w - 1] < D[h * w + w - 1]) h = k;
  if (!(D[h * w + w - 1] < INF)) return null;
  const path = new Array<number>(n);
  let j = w - 1;
  for (let i = n - 1; i >= 0; i--) {
    path[i] = a + j;
    if (i > 0) {
      const at = h * w + j;
      j -= back[i][at];
      h = backH[i][at];
    }
  }
  return path[0] === a ? path : null;
}

/** Fewest knots that keep the path within one grid frame (Douglas–Peucker), as [shot s, clip s]. */
function knotsOf(path: number[]): [number, number][] {
  const pts = path.map((j, i) => [i / GRID, j / GRID] as [number, number]);
  const keep = new Set<number>([0, pts.length - 1]);
  const tol = KNOT_TOLERANCE / GRID;
  const split = (lo: number, hi: number) => {
    if (hi - lo < 2) return;
    const [o0, s0] = pts[lo];
    const [o1, s1] = pts[hi];
    let worst = -1;
    let at = -1;
    for (let i = lo + 1; i < hi; i++) {
      const [o, s] = pts[i];
      const d = Math.abs(s - (s0 + ((o - o0) * (s1 - s0)) / (o1 - o0 || 1)));
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tol) {
      keep.add(at);
      split(lo, at);
      split(at, hi);
    }
  };
  split(0, pts.length - 1);
  return [...keep].sort((x, y) => x - y).map((i) => [Math.round(pts[i][0] * 1000) / 1000, Math.round(pts[i][1] * 1000) / 1000]);
}

/** The clip second shown at shot second o, linear between knots. */
function sourceAt(knots: [number, number][], o: number): number {
  if (o <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [o0, s0] = knots[i - 1];
    const [o1, s1] = knots[i];
    if (o <= o1) return o1 > o0 ? s0 + ((o - o0) * (s1 - s0)) / (o1 - o0) : s1;
  }
  const [oa, sa] = knots[knots.length - 2];
  const [ob, sb] = knots[knots.length - 1];
  return sb + ((o - ob) * (sb - sa)) / (ob - oa || 1);
}

/**
 * The motion track of a re-timed stretch as it plays in the shot: each shot frame
 * shows the change between the clip frames it steps over (none on a hold).
 */
function warpedTrack(g: { whole: number[]; edges: number[] }, knots: [number, number][], span: number): MotionTrack {
  const out: MotionTrack = { t: [], whole: [], edges: [] };
  const n = Math.floor(span * GRID);
  let prev = Math.round(sourceAt(knots, 0) * GRID);
  for (let i = 1; i < n; i++) {
    const cur = Math.min(g.whole.length - 1, Math.round(sourceAt(knots, i / GRID) * GRID));
    let w = 0;
    let e = 0;
    // The change over the clip frames stepped over, played in one shot frame: rates add up.
    for (let j = prev + 1; j <= cur; j++) {
      w += g.whole[j] ?? 0;
      e += g.edges[j] ?? 0;
    }
    out.t.push(i / GRID);
    out.whole.push(w);
    out.edges.push(e);
    prev = Math.max(prev, cur);
  }
  return out;
}

/** Lower is better: severe faults first, then how far timing, amount and the end are off. */
export function scoreOf(m: ClipMeasure, issues: QcIssue[]): number {
  const L = MEASURE_LIMITS;
  const severe = issues.filter((i) => i.severity === 'severe' && i.kind !== 'other').length;
  const minor = issues.filter((i) => i.severity === 'minor' && i.kind !== 'other').length;
  const limit = Math.max(L.timingAbs, L.timingRel * m.seconds);
  const timing = m.timingS != null ? m.timingS / limit : 0;
  const amount = m.amount != null && m.amount > 0 ? Math.abs(Math.log(m.amount)) : 0;
  const tail = m.tailOurs != null && m.tailRef != null ? Math.max(0, m.tailOurs - m.tailRef) * 0.5 : 0;
  return severe * 10 + minor * 2 + timing + amount + tail;
}

/** The track of raw[fromS, fromS + len) as it plays squeezed into `seconds`. */
function retime(raw: MotionTrack, fromS: number, len: number, seconds: number, span: number): MotionTrack {
  const speed = len / seconds;
  const out: MotionTrack = { t: [], whole: [], edges: [] };
  for (let i = 0; i < raw.t.length; i++) {
    const t = (raw.t[i] - fromS) / speed;
    if (t < 0 || t >= span) continue;
    out.t.push(t);
    // Per second of the played clip: the same change in less time.
    out.whole.push(raw.whole[i] * speed);
    out.edges.push(raw.edges[i] * speed);
  }
  return out;
}

/** The `count` best distinct stretches, best first (empty when the clip or the reference cannot be read). */
export async function bestWindows(
  seg: Pick<Seg, 'rawVideoUrl' | 'startS' | 'endS' | 'post' | 'shotType' | 'generatedSeconds'>,
  referenceUrl: string,
  /** `warp`: also try each good stretch re-timed (Settings › QC & auto-fix, on by default). */
  limits: { speedMin: number; speedMax: number; warp?: boolean },
  count = 3,
  /** Where the shot starts in the reference video (lib/social/clipQc.ts shotWindow); its place in the run by default. */
  referenceStartS: number = seg.startS,
): Promise<WindowPick[]> {
  const rawFile = seg.rawVideoUrl ? localPath(seg.rawVideoUrl) : null;
  const refFile = localPath(referenceUrl);
  if (!rawFile || !refFile) return [];
  const rawLen = (await probeDuration(rawFile).catch(() => 0)) || seg.generatedSeconds || 0;
  const seconds = seg.endS - seg.startS;
  if (!(rawLen > 0) || !(seconds > 0)) return [];
  const span = Math.max(0.3, seconds - 0.05);
  const [raw, ref] = await Promise.all([motionTrack(rawFile, 0, rawLen), motionTrack(refFile, referenceStartS, span)]);
  if (!raw || !ref) return [];
  const person = seg.shotType === 'character';
  // Every shot plays near real time (RECUT_SPEED), within the person speed limits too:
  // a squeezed or slowed stretch reads as fast-forward or slow motion inside the shot.
  const minLen = Math.max(0.3, seconds * Math.max(RECUT_SPEED.min, person ? limits.speedMin : 0));
  const maxLen = Math.min(rawLen, seconds * Math.min(RECUT_SPEED.max, person ? limits.speedMax : Infinity));
  if (minLen > maxLen) return [];

  const judge = (fromS: number, len: number) => {
    const m = compareTracks(retime(raw, fromS, len, seconds, span), ref, span, { person });
    const issues = measureIssues(m);
    return { m, issues, score: scoreOf(m, issues) };
  };

  const lens: number[] = [];
  const steps = 24;
  for (let k = 0; k <= steps; k++) lens.push(minLen * Math.pow(maxLen / minLen, k / steps));
  const all: { fromS: number; len: number; m: ClipMeasure; issues: QcIssue[]; score: number; warp?: [number, number][] }[] = [];
  for (const len of lens) {
    for (let fromS = 0; fromS + len <= rawLen + 1e-6; fromS += 0.1) all.push({ fromS, len, ...judge(fromS, len) });
  }
  all.sort((x, y) => x.score - y.score);
  // Distinct stretches: a runner-up 0.1 s away from the winner shows the same frames.
  const distinct = (list: typeof all, max: number) => {
    const out: typeof all = [];
    for (const c of list) {
      if (out.length >= max) break;
      if (out.some((p) => Math.abs(p.fromS - c.fromS) < 0.5 && Math.abs(p.fromS + p.len - (c.fromS + c.len)) < 0.5 && Boolean(p.warp) === Boolean(c.warp))) continue;
      out.push(c);
    }
    return out;
  };
  const curFrom = seg.post?.fromS ?? 0;
  const curTo = seg.post?.toS && seg.post.toS > curFrom ? Math.min(seg.post.toS, rawLen) : rawLen;

  // Re-timed: the best stretches and the one in use, each warped onto the
  // reference's motion and judged the same way as a stretch at one speed.
  const g = limits.warp ? onGrid(raw, rawLen) : null;
  const refCurve = g ? curve(onGrid(ref, span).whole) : null;
  const genCurve = g ? curve(g.whole) : null;
  const judgeKnots = (knots: [number, number][]) => {
    const m = compareTracks(warpedTrack(g!, knots, span), ref, span, { person });
    const issues = measureIssues(m);
    return { m, issues, score: scoreOf(m, issues) };
  };
  if (g && refCurve && genCurve) {
    const bases = [...distinct(all, 3), { fromS: curFrom, len: curTo - curFrom, ...judge(curFrom, curTo - curFrom) }];
    for (const base of bases) {
      const a = Math.round(base.fromS * GRID);
      const b = Math.min(genCurve.length - 1, Math.round((base.fromS + base.len) * GRID) - 1);
      const path = warpPath(refCurve, genCurve, a, b, person);
      if (!path) continue;
      const knots = knotsOf(path);
      if (knots.length < 3) continue; // a straight line: the stretch at one speed already
      const w = judgeKnots(knots);
      const amountMax = person ? MEASURE_LIMITS.amountMaxPerson : MEASURE_LIMITS.amountMax;
      const roomy = w.m.amount == null || w.m.stillReference || (w.m.amount >= MEASURE_LIMITS.amountMin * WARP_AMOUNT_MARGIN && w.m.amount <= amountMax / WARP_AMOUNT_MARGIN);
      if (roomy && w.score <= base.score - WARP_GAIN) all.push({ fromS: knots[0][1], len: knots[knots.length - 1][1] + 1 / GRID - knots[0][1], ...w, warp: knots });
    }
    all.sort((x, y) => x.score - y.score);
  }
  const picked = distinct(all, count);
  const currentScore = +(seg.post?.warp?.length && g ? judgeKnots(seg.post.warp) : judge(curFrom, curTo - curFrom)).score.toFixed(2);
  return picked.map((b) => ({
    fromS: Math.round(b.fromS * 100) / 100,
    toS: Math.round(Math.min(rawLen, b.fromS + b.len) * 100) / 100,
    speed: Math.round((b.len / seconds) * 100) / 100,
    score: +b.score.toFixed(2),
    issues: b.issues,
    measure: b.m,
    currentScore,
    ...(b.warp ? { warp: b.warp } : {}),
  }));
}
