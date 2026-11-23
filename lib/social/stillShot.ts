import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';

const exec = promisify(execFile);

/**
 * Is a reference shot a still picture? Measured, no AI, after rea-video's
 * still_motion / static_hold checks (github.com/JuneYaooo/rea-video,
 * rea_video/classify.py, Apache-2.0):
 *
 *   hold  the picture does not change at all (a card, a frozen frame);
 *   move  one picture moved as a whole at an even rate — a digital zoom and
 *         pan (Ken Burns): every frame is the one before it scaled and shifted
 *         by the same amount, with nothing in it moving on its own.
 *
 * Such a shot needs no video model: our drawn frame with the same zoom and
 * pan is the same shot, exactly (lib/render/kenburns.ts). Strict on purpose —
 * a real camera move on a real set (the detail shots of the jersey clones,
 * which the user rejected as stills, 2026-10-10) is never even: hand-held
 * shake, a rush-in, a roll, a hand or fabric moving. Those fail here.
 */
export interface StillMove {
  kind: 'hold' | 'move';
  /** Zoom per second: 0.05 = 5% closer each second; negative pulls out. */
  zoomPerS: number;
  /** Pan per second, as a share of the width / height: + = the picture travels right / down. */
  panXPerS: number;
  panYPerS: number;
}

const W = 64;
const FPS = 10;

export const STILL_LIMITS = {
  /** hold: no pair of frames differs more than this (mean grey, 0–255)… */
  holdPair: 1.2,
  /** …and first and last frames no more than this. */
  holdEnds: 2.5,
  /** move: after the best zoom+shift, a pair's difference at most this (grey levels)… */
  residual: 2.2,
  /** …and at most this share of what it was before the shift (the move explains the change)… */
  explained: 0.4,
  /** …unless it is down at the compression noise of a social download (frames blurred to sigma 1.5). */
  noise: 1.4,
  /** There must be motion: pairs differing at least this before the shift, on most pairs. */
  moving: 1.5,
  /** Even: each pair's zoom within this of the shot's median, and its shift within shiftJitter px. */
  zoomJitter: 0.004,
  shiftJitter: 0.6,
  /** Share of pairs that must pass each test. */
  share: 0.85,
  /** No region moving on its own: the worst 6×6 block after the shift at most this × the mean. */
  localBlock: 3.5,
} as const;

/** The shot's frames, grey, W wide, FPS a second. */
export async function frames(file: string, startS: number, seconds: number): Promise<{ px: Uint8Array[]; w: number; h: number }> {
  const { stdout, stderr } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-ss', startS.toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-vf', `fps=${FPS},scale=${W}:-2,format=gray,gblur=sigma=1.5`, '-an', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  const m = /, (\d+)x(\d+)/.exec(String(stderr).split('Output #0')[1] ?? '');
  const h = m ? Number(m[2]) : Math.round((W * 16) / 9);
  const n = Math.floor(stdout.length / (W * h));
  const px: Uint8Array[] = [];
  for (let i = 0; i < n; i++) px.push(new Uint8Array(stdout.subarray(i * W * h, (i + 1) * W * h)));
  return { px, w: W, h };
}

/** Mean difference between B and A scaled by s about the centre and shifted by (tx, ty), inside a margin. */
function warpDiff(A: Uint8Array, B: Uint8Array, w: number, h: number, s: number, tx: number, ty: number, blocks?: { sum: number[]; n: number[] }): number {
  const mx = Math.round(w * 0.12);
  const my = Math.round(h * 0.12);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  let sum = 0;
  let n = 0;
  for (let y = my; y < h - my; y++) {
    for (let x = mx; x < w - mx; x++) {
      // Where this pixel of B was in A: B = A scaled by s and shifted.
      const ax = (x - cx - tx) / s + cx;
      const ay = (y - cy - ty) / s + cy;
      const x0 = Math.floor(ax);
      const y0 = Math.floor(ay);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) continue;
      const fx = ax - x0;
      const fy = ay - y0;
      const i = y0 * w + x0;
      const v = (A[i] * (1 - fx) + A[i + 1] * fx) * (1 - fy) + (A[i + w] * (1 - fx) + A[i + w + 1] * fx) * fy;
      const d = Math.abs(B[y * w + x] - v);
      sum += d;
      n++;
      if (blocks) {
        const b = Math.floor((y / h) * 6) * 6 + Math.floor((x / w) * 6);
        blocks.sum[b] += d;
        blocks.n[b]++;
      }
    }
  }
  return n ? sum / n : Infinity;
}

/** The zoom and shift that best take A to B (a pattern search), and what is left. */
export function bestMove(A: Uint8Array, B: Uint8Array, w: number, h: number): { s: number; tx: number; ty: number; residual: number; before: number } {
  const before = warpDiff(A, B, w, h, 1, 0, 0);
  let cur = { s: 1, tx: 0, ty: 0, r: before };
  for (const step of [{ s: 0.016, t: 2 }, { s: 0.008, t: 1 }, { s: 0.004, t: 0.5 }, { s: 0.002, t: 0.25 }, { s: 0.001, t: 0.125 }]) {
    let improved = true;
    while (improved) {
      improved = false;
      for (const [ds, dx, dy] of [[step.s, 0, 0], [-step.s, 0, 0], [0, step.t, 0], [0, -step.t, 0], [0, 0, step.t], [0, 0, -step.t]]) {
        const s = cur.s + ds;
        const tx = cur.tx + dx;
        const ty = cur.ty + dy;
        if (s < 0.85 || s > 1.15 || Math.abs(tx) > 6 || Math.abs(ty) > 6) continue;
        const r = warpDiff(A, B, w, h, s, tx, ty);
        if (r < cur.r - 1e-6) {
          cur = { s, tx, ty, r };
          improved = true;
        }
      }
    }
  }
  return { s: cur.s, tx: cur.tx, ty: cur.ty, residual: cur.r, before };
}

/** STILL_DEBUG=1: say why a shot is not a still (for tuning). */
const why = (reason: string): null => {
  if (process.env.STILL_DEBUG) console.log(`[still] ${reason}`);
  return null;
};

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

/** The shot [startS, endS) of `file` as a still picture, or null when it is filmed (or too short to tell). */
export async function stillOf(file: string, startS: number, endS: number): Promise<StillMove | null> {
  const L = STILL_LIMITS;
  // Leave the cuts out: a transition's frames are not the picture.
  const from = startS + 0.1;
  const seconds = endS - startS - 0.2;
  if (seconds < 0.6) return null;
  const { px, w, h } = await frames(file, from, seconds);
  if (px.length < 6) return null;
  const pairs = px.slice(1).map((B, i) => ({ A: px[i], B }));
  const rawDiff = (A: Uint8Array, B: Uint8Array) => {
    let s = 0;
    for (let i = 0; i < A.length; i++) s += Math.abs(A[i] - B[i]);
    return s / A.length;
  };
  const pairDiffs = pairs.map((p) => rawDiff(p.A, p.B));
  const pass = (ok: boolean[]) => ok.filter(Boolean).length >= Math.ceil(ok.length * L.share);

  if (Math.max(...pairDiffs) <= L.holdPair && rawDiff(px[0], px[px.length - 1]) <= L.holdEnds) {
    return { kind: 'hold', zoomPerS: 0, panXPerS: 0, panYPerS: 0 };
  }
  // A slow move changes neighbouring frames by less than the compression noise:
  // frames `k` apart are compared instead, the nearest k at which it shows.
  let k = 1;
  let strided = pairs;
  let diffs = pairDiffs;
  for (const step of [1, 2, 3, 4, 6]) {
    const list = px.slice(step).map((B, i) => ({ A: px[i], B })).filter((_, i) => i % step === 0);
    if (list.length < 5) break;
    k = step;
    strided = list;
    diffs = list.map((p) => rawDiff(p.A, p.B));
    if (median(diffs) >= L.moving) break;
  }
  // Cheap first: an even move changes each pair about as much as the next.
  const md = median(diffs);
  if (md < L.moving) return why(`no motion (median ${md.toFixed(2)} at stride ${k})`);
  if (!pass(diffs.map((d) => d <= md * 1.8 && d >= md * 0.5))) return why(`uneven change ${diffs.map((d) => d.toFixed(1)).join(' ')}`);

  const moves = strided.map((p) => bestMove(p.A, p.B, w, h));
  if (!pass(moves.map((m) => m.residual <= L.residual && m.residual <= Math.max(L.noise, L.explained * m.before)))) return why(`not one picture moving: ${moves.map((m) => `${m.residual.toFixed(2)}/${m.before.toFixed(2)}`).join(' ')}`);
  const s = median(moves.map((m) => m.s));
  const tx = median(moves.map((m) => m.tx));
  const ty = median(moves.map((m) => m.ty));
  if (!pass(moves.map((m) => Math.abs(m.s - s) <= L.zoomJitter && Math.abs(m.tx - tx) <= L.shiftJitter && Math.abs(m.ty - ty) <= L.shiftJitter))) return why(`uneven move: ${moves.map((m) => `${m.s.toFixed(3)},${m.tx},${m.ty}`).join(' ')}`);
  // Nothing moving on its own: after the shot's own move, no block much worse than the rest.
  const local = strided.map((p) => {
    const blocks = { sum: new Array<number>(36).fill(0), n: new Array<number>(36).fill(0) };
    const mean = warpDiff(p.A, p.B, w, h, s, tx, ty, blocks);
    // Blocks cut by the margin have few pixels: only blocks with enough of them count.
    const per = blocks.sum.map((v, i) => (blocks.n[i] >= 20 ? v / blocks.n[i] : 0));
    return Math.max(...per) <= Math.max(L.localBlock * mean, 4);
  });
  if (!pass(local)) return why('something in the picture moves on its own');
  return {
    kind: 'move',
    zoomPerS: Math.round((Math.pow(s, FPS / k) - 1) * 1000) / 1000,
    panXPerS: Math.round(((tx * FPS) / k / w) * 1000) / 1000,
    panYPerS: Math.round(((ty * FPS) / k / h) * 1000) / 1000,
  };
}
