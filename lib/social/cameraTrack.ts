/**
 * The camera's move between two frames, from points followed one by one.
 *
 * Fitting the whole picture at once (stillShot.ts bestMove) let a caption decide: it is
 * the sharpest thing in a dark close-up and it never moves, so a push-in of about 18%
 * on a dark jersey measured 2% and the plan said "static camera" (Longhorns reference
 * shots 3, 4 and 5, 2026-12-24). Here
 *
 *   overlay   sharp points that stay put while the rest of the picture moves are text or
 *             stickers laid over the video: they are left out,
 *   points    the clearest point of each small cell is followed to the next frame,
 *   move      the zoom + shift most points agree on is taken; a hand or a turning
 *             product is outvoted.
 */

export interface Grey {
  px: Float32Array;
  w: number;
  h: number;
}

/** Zoom, roll and shift of one step; x' = s·x − r·y + tx, from the middle of the picture. */
export interface Step {
  s: number;
  r: number;
  tx: number;
  ty: number;
  /** Share of the followed points that move this way. */
  agree: number;
  points: number;
  /** The frame's size, to turn the shift into a share of it. */
  w: number;
  h: number;
  /** Zoom of each quarter of the picture by itself (0 = none), null when it has too few points. */
  quarters: (number | null)[];
}

const CELL = 12;
const R = 6;
const LEVELS = 4;
/** Most points followed in one step: more only cost time. */
const MAX_POINTS = 140;
/** Smallest texture (lowest eigenvalue, grey levels² per pixel) a point needs to be followed. */
const TEXTURE = 1.2;

function half(a: Grey): Grey {
  const w = a.w >> 1;
  const h = a.h >> 1;
  const px = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 2 * y * a.w + 2 * x;
      px[y * w + x] = (a.px[i] + a.px[i + 1] + a.px[i + a.w] + a.px[i + a.w + 1]) / 4;
    }
  return { px, w, h };
}

export function pyramid(a: Grey): Grey[] {
  const out = [a];
  while (out.length < LEVELS && Math.min(out[out.length - 1].w, out[out.length - 1].h) > 48) out.push(half(out[out.length - 1]));
  return out;
}

function at(a: Grey, x: number, y: number): number {
  const cx = Math.min(a.w - 1.001, Math.max(0, x));
  const cy = Math.min(a.h - 1.001, Math.max(0, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const i = y0 * a.w + x0;
  return (a.px[i] * (1 - fx) + a.px[i + 1] * fx) * (1 - fy) + (a.px[i + a.w] * (1 - fx) + a.px[i + a.w + 1] * fx) * fy;
}

/** The clearest point of each cell, outside the overlay. */
export function pickPoints(a: Grey, overlay: Uint8Array | null): { x: number; y: number }[] {
  const { px, w, h } = a;
  const out: { x: number; y: number }[] = [];
  const m = R + 2;
  const eig = (x: number, y: number) => {
    let xx = 0;
    let yy = 0;
    let xy = 0;
    for (let v = -3; v <= 3; v++)
      for (let u = -3; u <= 3; u++) {
        const i = (y + v) * w + x + u;
        const gx = (px[i + 1] - px[i - 1]) / 2;
        const gy = (px[i + w] - px[i - w]) / 2;
        xx += gx * gx;
        yy += gy * gy;
        xy += gx * gy;
      }
    return ((xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy)) / 49;
  };
  for (let cy = m; cy < h - m; cy += CELL)
    for (let cx = m; cx < w - m; cx += CELL) {
      let best = TEXTURE;
      let p: { x: number; y: number } | null = null;
      for (let y = cy; y < Math.min(cy + CELL, h - m); y += 2)
        for (let x = cx; x < Math.min(cx + CELL, w - m); x += 2) {
          if (overlay?.[y * w + x]) continue;
          const e = eig(x, y);
          if (e > best) {
            best = e;
            p = { x, y };
          }
        }
      if (p) out.push(p);
    }
  // Thinned evenly, so a busy part of the picture does not get the whole vote.
  const every = Math.max(1, out.length / MAX_POINTS);
  return every === 1 ? out : Array.from({ length: MAX_POINTS }, (_, i) => out[Math.floor(i * every)]);
}

/** Where a point of A is in B (pyramidal Lucas–Kanade), or null when it is lost. */
function follow(A: Grey[], B: Grey[], p: { x: number; y: number }): { x: number; y: number } | null {
  let dx = 0;
  let dy = 0;
  let err = 0;
  for (let l = A.length - 1; l >= 0; l--) {
    const a = A[l];
    const b = B[l];
    const k = 1 / (1 << l);
    const px = (p.x + 0.5) * k - 0.5;
    const py = (p.y + 0.5) * k - 0.5;
    if (l < A.length - 1) {
      dx *= 2;
      dy *= 2;
    }
    let xx = 0;
    let yy = 0;
    let xy = 0;
    const I: number[] = [];
    const gx: number[] = [];
    const gy: number[] = [];
    for (let v = -R; v <= R; v++)
      for (let u = -R; u <= R; u++) {
        const X = px + u;
        const Y = py + v;
        const ix = (at(a, X + 1, Y) - at(a, X - 1, Y)) / 2;
        const iy = (at(a, X, Y + 1) - at(a, X, Y - 1)) / 2;
        I.push(at(a, X, Y));
        gx.push(ix);
        gy.push(iy);
        xx += ix * ix;
        yy += iy * iy;
        xy += ix * iy;
      }
    const det = xx * yy - xy * xy;
    if (det < 1e-3) {
      if (l === 0) return null;
      continue;
    }
    for (let it = 0; it < 12; it++) {
      let bx = 0;
      let by = 0;
      err = 0;
      let j = 0;
      for (let v = -R; v <= R; v++)
        for (let u = -R; u <= R; u++, j++) {
          const d = I[j] - at(b, px + u + dx, py + v + dy);
          bx += d * gx[j];
          by += d * gy[j];
          err += Math.abs(d);
        }
      const ux = (yy * bx - xy * by) / det;
      const uy = (xx * by - xy * bx) / det;
      dx += ux;
      dy += uy;
      if (Math.hypot(ux, uy) < 0.01) break;
    }
    if (!Number.isFinite(dx) || Math.hypot(dx, dy) * (1 << l) > A[0].w * 0.4) return null;
  }
  const x = p.x + dx;
  const y = p.y + dy;
  if (x < 1 || y < 1 || x > A[0].w - 2 || y > A[0].h - 2) return null;
  return err / (2 * R + 1) ** 2 > 18 ? null : { x, y };
}

interface Pair {
  x: number;
  y: number;
  u: number;
  v: number;
}

function fit(ps: Pair[]): { s: number; r: number; tx: number; ty: number } | null {
  const n = ps.length;
  if (n < 2) return null;
  let mx = 0;
  let my = 0;
  let mu = 0;
  let mv = 0;
  for (const p of ps) {
    mx += p.x / n;
    my += p.y / n;
    mu += p.u / n;
    mv += p.v / n;
  }
  let d = 0;
  let a = 0;
  let b = 0;
  for (const p of ps) {
    const x = p.x - mx;
    const y = p.y - my;
    a += x * (p.u - mu) + y * (p.v - mv);
    b += x * (p.v - mv) - y * (p.u - mu);
    d += x * x + y * y;
  }
  if (d < 1) return null;
  const s = a / d;
  const r = b / d;
  return { s, r, tx: mu - s * mx + r * my, ty: mv - r * mx - s * my };
}

const off = (m: { s: number; r: number; tx: number; ty: number }, p: Pair) => Math.hypot(m.s * p.x - m.r * p.y + m.tx - p.u, m.r * p.x + m.s * p.y + m.ty - p.v);
/** How far off a point may land and still count: a fast move blurs the frames, so it grows with the move. */
const near = (m: { s: number; r: number; tx: number; ty: number }, p: Pair) =>
  off(m, p) < 0.6 + Math.min(2, 0.12 * Math.hypot((m.s - 1) * p.x - m.r * p.y + m.tx, m.r * p.x + (m.s - 1) * p.y + m.ty));

/** The move most points agree on, or null when too few can be followed. */
export function stepOf(A: Grey[], B: Grey[], points: { x: number; y: number }[]): Step | null {
  const cx = (A[0].w - 1) / 2;
  const cy = (A[0].h - 1) / 2;
  const ps: Pair[] = [];
  for (const p of points) {
    const q = follow(A, B, p);
    if (!q) continue;
    const back = follow(B, A, q);
    if (!back || Math.hypot(back.x - p.x, back.y - p.y) > 0.7) continue;
    ps.push({ x: p.x - cx, y: p.y - cy, u: q.x - cx, v: q.y - cy });
  }
  if (ps.length < 10) return null;
  // The same draw every time: a shot must measure the same twice.
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  let best: Pair[] = [];
  for (let i = 0; i < 250; i++) {
    const a = ps[rnd(ps.length)];
    const b = ps[rnd(ps.length)];
    if (Math.hypot(a.x - b.x, a.y - b.y) < A[0].w * 0.15) continue;
    const m = fit([a, b]);
    if (!m || m.s < 0.6 || m.s > 1.6 || Math.abs(m.r) > 0.3) continue;
    const inl = ps.filter((p) => near(m, p));
    if (inl.length > best.length) best = inl;
  }
  if (best.length < 6) return null;
  let m = fit(best)!;
  for (let i = 0; i < 3; i++) {
    const again = ps.filter((p) => near(m, p));
    if (again.length < 6) break;
    best = again;
    m = fit(best)!;
  }
  const quarters = [0, 1, 2, 3].map((q) => {
    const own = ps.filter((p) => (p.x >= 0 ? 1 : 0) + (p.y >= 0 ? 2 : 0) === q);
    if (own.length < 4) return null;
    // How far each point went out from the middle, the shift taken off.
    const v = own.map((p) => ((p.u - m.tx - p.x) * p.x + (p.v - m.ty - p.y) * p.y) / Math.max(p.x * p.x + p.y * p.y, 400)).sort((a, b) => a - b);
    return v[v.length >> 1];
  });
  return { ...m, agree: best.length / ps.length, points: ps.length, w: A[0].w, h: A[0].h, quarters };
}

/** Text and stickers laid over the video: sharp, and not moving while the picture around it does. */
export function overlayMask(frames: Grey[]): Uint8Array | null {
  const { w, h } = frames[0];
  const n = frames.length;
  if (n < 4) return null;
  const edge = new Float32Array(w * h);
  const vary = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    let sum = 0;
    let sq = 0;
    for (const f of frames) {
      sum += f.px[i];
      sq += f.px[i] * f.px[i];
    }
    vary[i] = Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
  }
  // The edge every frame has in the same place: the average picture's own edge (a moving edge blurs away in it).
  const mean = new Float32Array(w * h);
  for (const f of frames) for (let i = 0; i < w * h; i++) mean[i] += f.px[i] / n;
  let sharp = 0;
  let still = 0;
  const hit = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      edge[i] = Math.hypot(mean[i + 1] - mean[i - 1], mean[i + w] - mean[i - w]) / 2;
      if (edge[i] < 8) continue;
      sharp++;
      if (vary[i] < 0.22 * edge[i]) {
        still++;
        hit[i] = 1;
      }
    }
  // Most of the picture keeps still: a still camera, nothing to tell apart.
  if (!sharp || !still) return null;
  const out = new Uint8Array(w * h);
  const pad = 5;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!hit[y * w + x]) continue;
      for (let v = Math.max(0, y - pad); v <= Math.min(h - 1, y + pad); v++) for (let u = Math.max(0, x - pad); u <= Math.min(w - 1, x + pad); u++) out[v * w + u] = 1;
    }
  let covered = 0;
  for (let i = 0; i < out.length; i++) covered += out[i];
  return covered > 0.45 * out.length ? null : out;
}

/**
 * Share of the edges along the picture's border that stayed put although this move (zoom,
 * shift in px, over all the frames) would have carried them away. The border is the set,
 * never a caption: when a good part of it did not move, the camera did not either, whatever
 * fills the middle (a jersey pushed into a locker carried every point with it).
 */
export function stillBorder(frames: Grey[], move: { zoom: number; tx: number; ty: number }): number {
  const { w, h } = frames[0];
  const n = frames.length;
  const mean = new Float32Array(w * h);
  for (const f of frames) for (let i = 0; i < w * h; i++) mean[i] += f.px[i] / n;
  const first = frames[0].px;
  const band = Math.round(w * 0.08);
  let edges = 0;
  let still = 0;
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      if (x >= band && x < w - band && y >= band && y < h - band) continue;
      const i = y * w + x;
      const gx = (first[i + 1] - first[i - 1]) / 2;
      const gy = (first[i + w] - first[i - w]) / 2;
      const g = Math.hypot(gx, gy);
      if (g < 5) continue;
      // How far the move carries this edge across itself; along itself nothing would show, and a
      // small move only blurs it (a 4% push-in measured a third of its edges as still).
      const dx = move.zoom * (x - w / 2) + move.tx;
      const dy = move.zoom * (y - h / 2) + move.ty;
      if (Math.abs(dx * gx + dy * gy) / g < 8) continue;
      edges++;
      const mx = (mean[i + 1] - mean[i - 1]) / 2;
      const my = (mean[i + w] - mean[i - w]) / 2;
      // Still there, as sharp and the same way, in the average of all frames.
      if ((mx * gx + my * gy) / g > 0.7 * g) still++;
    }
  return edges < 60 ? 0 : still / edges;
}
