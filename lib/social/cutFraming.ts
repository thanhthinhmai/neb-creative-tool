import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';

const exec = promisify(execFile);

/**
 * What a cut does to the picture, measured — no AI: is the shot after it the
 * same picture as the shot before, closer (a punch-in), wider (a pull-out) or
 * the same framing (a jump cut), or a new picture altogether? Idea from
 * github.com/kelano86/reverse-video (punch-in / jump-cut detection between
 * shots).
 *
 * The last frame before the cut and the first after it are fitted: the zoom and
 * place at which the second is a part of the first (or the first a part of the
 * second) with the best normalised correlation. A punch-in on one take matches
 * well at its zoom; two different shots match nowhere. On real references
 * (scripts/check-cut-framing.ts, 2026-12-06) a "punch-in" was as often a closer
 * angle on the same set (a jersey, then its patch) as a crop of one take: the
 * words say so, and the plan treats it as evidence, not a verdict.
 *
 * INFO ONLY, for drawing the frames: a punch-in or a jump cut means the two
 * shots are one set, one person, one light, and the plan should draw them so
 * (sameSetAs). Never used to crop or zoom a clip (no-clip-edit-jumps rule): our
 * shot is drawn and generated at its own framing.
 */
export interface CutFraming {
  kind: 'punch-in' | 'pull-out' | 'jump' | 'new';
  /** How much bigger the picture is after the cut: 1.3 = 30% closer. 1 for a new picture. */
  zoom: number;
  /** Where the shot after sits in the shot before, centre offset as a share of the width / height (+ = right / down). */
  dx: number;
  dy: number;
  /** Normalised correlation at the best fit (−1…1). */
  match: number;
  /** One line for the analysis and the plan. */
  description: string;
}

export const CUT_FRAMING_LIMITS = {
  /** The two frames are one picture when they correlate at least this well at the best fit. */
  match: 0.72,
  /** Zoom past these: a punch-in / a pull-out; between them: the same framing (a jump cut). */
  punch: 1.08,
  pull: 1 / 1.08,
  /** Zooms searched (ratio of the shot after to the shot before). */
  zoomLo: 0.55,
  zoomHi: 2.0,
  /** The part of the frame compared must cover at least this share of it. */
  cover: 0.35,
} as const;

const W = 96;

/** One frame, grey, W wide, lightly blurred against compression noise. */
async function greyAt(file: string, atS: number): Promise<{ px: Float32Array; w: number; h: number } | null> {
  const { stdout, stderr } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-ss', Math.max(0, atS).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${W}:-2,format=gray,gblur=sigma=1`, '-an', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
  );
  const m = /, (\d+)x(\d+)/.exec(String(stderr).split('Output #0')[1] ?? '');
  const h = m ? Number(m[2]) : Math.floor(stdout.length / W);
  if (!h || stdout.length < W * h) return null;
  return { px: Float32Array.from(stdout.subarray(0, W * h)), w: W, h };
}

/** Halve a picture (box filter). */
function half(p: { px: Float32Array; w: number; h: number }) {
  const w = Math.floor(p.w / 2);
  const h = Math.floor(p.h / 2);
  const px = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * p.w + 2 * x;
    px[y * w + x] = (p.px[i] + p.px[i + 1] + p.px[i + p.w] + p.px[i + p.w + 1]) / 4;
  }
  return { px, w, h };
}

/**
 * Correlation of B with A when B's pixel (x, y) is A's pixel ((x − cx)/s + ux, (y − cy)/s + uy):
 * B is A zoomed by s about A's point (ux, uy). Only B's pixels that land inside A count.
 */
function corr(A: { px: Float32Array; w: number; h: number }, B: { px: Float32Array; w: number; h: number }, s: number, ux: number, uy: number): { r: number; cover: number } {
  const { w, h } = B;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  let n = 0;
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  const step = 1;
  let total = 0;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      total++;
      const ax = (x - cx) / s + ux;
      const ay = (y - cy) / s + uy;
      const x0 = Math.floor(ax);
      const y0 = Math.floor(ay);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= A.w || y0 + 1 >= A.h) continue;
      const fx = ax - x0;
      const fy = ay - y0;
      const i = y0 * A.w + x0;
      const a = (A.px[i] * (1 - fx) + A.px[i + 1] * fx) * (1 - fy) + (A.px[i + A.w] * (1 - fx) + A.px[i + A.w + 1] * fx) * fy;
      const b = B.px[y * w + x];
      n++;
      sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
    }
  }
  const cover = total ? n / total : 0;
  if (n < 20) return { r: -1, cover };
  const va = saa - (sa * sa) / n;
  const vb = sbb - (sb * sb) / n;
  // A flat patch (a wall, a white card) correlates with anything: no match.
  if (va < n * 25 || vb < n * 25) return { r: -1, cover };
  return { r: (sab - (sa * sb) / n) / Math.sqrt(va * vb), cover };
}

interface Fit { s: number; ux: number; uy: number; r: number }

/** The best zoom and place of B in A: a grid at half size, then a pattern search at full size. */
export function fitCut(A: { px: Float32Array; w: number; h: number }, B: { px: Float32Array; w: number; h: number }): Fit {
  const L = CUT_FRAMING_LIMITS;
  const a2 = half(A);
  const b2 = half(B);
  const ok = (c: { r: number; cover: number }) => (c.cover >= L.cover ? c.r : -1);
  const seeds: Fit[] = [];
  for (let s = L.zoomLo; s <= L.zoomHi * 1.001; s *= 1.08) {
    // B's centre lands anywhere B, at this zoom, still mostly overlaps A.
    const rx = Math.max(1, a2.w / 2 + b2.w / (2 * s) - 2);
    const ry = Math.max(1, a2.h / 2 + b2.h / (2 * s) - 2);
    for (let uy = (a2.h - 1) / 2 - ry; uy <= (a2.h - 1) / 2 + ry; uy += 3) {
      for (let ux = (a2.w - 1) / 2 - rx; ux <= (a2.w - 1) / 2 + rx; ux += 3) {
        const r = ok(corr(a2, b2, s, ux, uy));
        if (r > -1) seeds.push({ s, ux, uy, r });
      }
    }
  }
  seeds.sort((p, q) => q.r - p.r);
  let best: Fit = { s: 1, ux: (A.w - 1) / 2, uy: (A.h - 1) / 2, r: ok(corr(A, B, 1, (A.w - 1) / 2, (A.h - 1) / 2)) };
  for (const seed of seeds.slice(0, 4)) {
    let cur: Fit = { s: seed.s, ux: seed.ux * 2 + 0.5, uy: seed.uy * 2 + 0.5, r: -1 };
    cur.r = ok(corr(A, B, cur.s, cur.ux, cur.uy));
    for (const st of [{ s: 0.03, t: 2 }, { s: 0.015, t: 1 }, { s: 0.007, t: 0.5 }]) {
      let improved = true;
      while (improved) {
        improved = false;
        for (const [ds, dx, dy] of [[st.s, 0, 0], [-st.s, 0, 0], [0, st.t, 0], [0, -st.t, 0], [0, 0, st.t], [0, 0, -st.t]]) {
          const s = cur.s * (1 + ds);
          if (s < L.zoomLo || s > L.zoomHi) continue;
          const r = ok(corr(A, B, s, cur.ux + dx, cur.uy + dy));
          if (r > cur.r + 1e-5) {
            cur = { s, ux: cur.ux + dx, uy: cur.uy + dy, r };
            improved = true;
          }
        }
      }
    }
    if (cur.r > best.r) best = cur;
  }
  return best;
}

const pct = (v: number) => `${Math.round(Math.abs(v) * 100)}%`;

/** Read a fit as a cut's framing. */
export function framingOf(fit: Fit, w: number, h: number): CutFraming {
  const L = CUT_FRAMING_LIMITS;
  const match = +fit.r.toFixed(3);
  // A best fit at the edge of the zooms searched is a stray match on a small patch (a caption both
  // frames share, 2.4× on four Ginzan cuts that were new pictures): not one picture.
  const atEdge = fit.s >= L.zoomHi * 0.97 || fit.s <= L.zoomLo * 1.03;
  if (fit.r < L.match || atEdge) return { kind: 'new', zoom: 1, dx: 0, dy: 0, match, description: 'a new picture (not the shot before, closer or wider)' };
  const zoom = +fit.s.toFixed(2);
  const dx = +((fit.ux - (w - 1) / 2) / w).toFixed(3);
  const dy = +((fit.uy - (h - 1) / 2) / h).toFixed(3);
  const where = Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08 ? '' : `, toward the ${[dy < -0.08 ? 'top' : dy > 0.08 ? 'bottom' : '', dx < -0.08 ? 'left' : dx > 0.08 ? 'right' : ''].filter(Boolean).join(' ')} of it`;
  if (zoom >= L.punch) return { kind: 'punch-in', zoom, dx, dy, match, description: `closer on the shot before: it shows a part of it about ${pct(zoom - 1)} closer${where} — a punch-in or a closer angle on the same set, person and light` };
  if (zoom <= L.pull) return { kind: 'pull-out', zoom, dx, dy, match, description: `wider than the shot before: it shows it and more, about ${pct(1 / zoom - 1)} wider — a pull-out on the same set, person and light` };
  return { kind: 'jump', zoom, dx, dy, match, description: 'a jump cut: the same framing as the shot before, a moment later — the same set, person and light' };
}

/** The framing change at a cut at `cutS` of `file`: the frame just before against the frame just after. Null when the frames cannot be read. */
export async function cutFramingAt(file: string, cutS: number, prevStartS: number, nextEndS: number): Promise<CutFraming | null> {
  // Back off from the cut so neither frame is the cut's blend; stay inside each shot.
  const before = Math.max(prevStartS + 0.01, cutS - 0.08);
  const after = Math.min(nextEndS - 0.02, cutS + 0.06);
  const [A, B] = await Promise.all([greyAt(file, before), greyAt(file, after)]);
  if (!A || !B || A.w !== B.w || A.h !== B.h) return null;
  return framingOf(fitCut(A, B), A.w, A.h);
}

/** SOCIAL_CUT_FRAMING=off: do not measure the cuts' framing. */
export const cutFramingOn = () => (process.env.SOCIAL_CUT_FRAMING ?? '').trim().toLowerCase() !== 'off';
