/**
 * The reference's own zoom, made in the edit: its measured path (cameraMove.ts) as a
 * moving window on the clip. A constant ease put the move at the wrong time — the
 * references push quickly first and then creep (Rays, Longhorns; 2026-12-25).
 *
 * A point: [share of the shot 0–1, zoom, shift x, shift y, roll] — the picture zoomed and
 * turned about its middle, then shifted by a share of the frame's width and height, all
 * since the shot's first frame. Roll in radians, + = the picture turns clockwise.
 */
export type CameraPoint = [number, number, number, number, number];

/** Points a path is kept with: enough for a quick start and a slow end, few enough for one ffmpeg expression. */
const KNOTS = 9;

/** One step between two frames: zoom factor, roll (radians) and shift (share of the frame). */
export interface PathStep {
  s: number;
  r: number;
  x: number;
  y: number;
}

/** The steps (evenly spaced; null = not readable, filled from its neighbours) joined into a smooth path over the whole shot. aspect = height ÷ width. */
export function pathOf(steps: (PathStep | null)[], aspect: number): CameraPoint[] | null {
  if (steps.length < 3 || steps.filter(Boolean).length < steps.length * 0.6) return null;
  const filled = steps.map((p, i) => {
    if (p) return p;
    for (let d = 1; d < steps.length; d++) {
      const q = steps[i - d] ?? steps[i + d];
      if (q) return q;
    }
    return { s: 1, r: 0, x: 0, y: 0 };
  });
  // Smoothed step by step, not point by point: the path then keeps its total.
  const smooth = filled.map((_, i) => {
    const near = [[i - 1, 1], [i, 2], [i + 1, 1]].map(([k, w]) => ({ p: filled[Math.min(filled.length - 1, Math.max(0, k))], w }));
    const avg = (f: (p: PathStep) => number) => near.reduce((n, q) => n + f(q.p) * q.w, 0) / 4;
    return { s: avg((p) => p.s), r: avg((p) => p.r), x: avg((p) => p.x), y: avg((p) => p.y) };
  });
  const all: number[][] = [[1, 0, 0, 0]];
  for (const p of smooth) {
    const [s, x, y, r] = all[all.length - 1];
    const [c, d] = [p.s * Math.cos(p.r), p.s * Math.sin(p.r)];
    all.push([s * p.s, c * x - d * y * aspect + p.x, (d * x) / aspect + c * y + p.y, r + p.r]);
  }
  const n = Math.min(KNOTS, all.length);
  const round = (v: number) => Math.round(v * 10000) / 10000;
  return Array.from({ length: n }, (_, k) => {
    const u = k / (n - 1);
    const at = u * (all.length - 1);
    const i = Math.min(all.length - 2, Math.floor(at));
    const v = [0, 1, 2, 3].map((c) => round(all[i][c] + (all[i + 1][c] - all[i][c]) * (at - i)));
    return [round(u), v[0], v[1], v[2], v[3]] as CameraPoint;
  });
}

/**
 * The window of the clip on show at one point: its corners (top left, top right, bottom left,
 * bottom right) as shares of the frame; how far it had to be moved to stay inside; and
 * whether it fits at all (a window turned on a small zoom sticks out).
 */
function windowAt([, s, x, y, r]: CameraPoint, aspect: number, share: number): { corners: number[]; off: number; fits: boolean } {
  const z = Math.max(1, s);
  const a = r * share;
  const [c, d] = [Math.cos(a) / z, Math.sin(a) / z];
  // Back from the shown picture to the clip, in widths.
  const back = (u: number, v: number) => [c * u + d * v, -d * u + c * v];
  const half = [0.5 * c + 0.5 * aspect * Math.abs(d), (0.5 * Math.abs(d) + 0.5 * aspect * c) / aspect];
  const mid = back(-x, -y * aspect);
  const want = [0.5 + mid[0], 0.5 + mid[1] / aspect];
  const got = want.map((v, k) => (half[k] >= 0.5 ? 0.5 : Math.min(1 - half[k], Math.max(half[k], v))));
  const corners = [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]].flatMap(([u, v]) => {
    const [px, py] = back(u, v * aspect);
    return [got[0] + px, got[1] + py / aspect];
  });
  return { corners, off: Math.max(Math.abs(got[0] - want[0]), Math.abs(got[1] - want[1])), fits: Math.max(...half) <= 0.5005 };
}

/** The largest part of the reference's roll the zoom leaves room for, at every point. */
function rollShare(path: CameraPoint[], aspect: number): number {
  for (let share = 1; share > 0; share = Math.round((share - 0.1) * 10) / 10) if (path.every((p) => windowAt(p, aspect, share).fits)) return share;
  return 0;
}

/** How far (share of the frame) the edit's window misses the path at worst: a pan with no zoom would leave the picture. */
export function pathMiss(path: CameraPoint[], aspect = 16 / 9): number {
  const share = rollShare(path, aspect);
  return Math.max(...path.map((p) => Math.max(windowAt(p, aspect, share).off, p[1] < 1 ? 1 - p[1] : 0)));
}

/** A path as an ffmpeg `perspective` filter over `frames` frames. Null when it is no path. */
export function pathFilter(path: CameraPoint[] | undefined, frames: number, aspect: number): string | null {
  if (!path || path.length < 2 || path[path.length - 1][0] !== 1) return null;
  const share = rollShare(path, aspect);
  const corners = path.map((p) => windowAt(p, aspect, share).corners);
  const n = path.length;
  const u = path.map((p) => p[0]);
  // A cubic through the points with even tangents: no kink in the speed. The same linear rule on every corner keeps the picture's shape.
  const track = (k: number) => {
    const v = corners.map((b) => b[k]);
    const m = v.map((_, i) => (v[Math.min(n - 1, i + 1)] - v[Math.max(0, i - 1)]) / (u[Math.min(n - 1, i + 1)] - u[Math.max(0, i - 1)]));
    const f = (x: number) => x.toFixed(6);
    const seg = (i: number) => {
      const h = u[i + 1] - u[i];
      const d = (v[i + 1] - v[i]) / h;
      const c2 = (3 * d - 2 * m[i] - m[i + 1]) / h;
      const c3 = (m[i] + m[i + 1] - 2 * d) / (h * h);
      const t = `(ld(0)-${f(u[i])})`;
      return `(${f(v[i])}+${t}*(${f(m[i])}+${t}*(${f(c2)}+${t}*(${f(c3)}))))`;
    };
    let expr = seg(n - 2);
    for (let i = n - 3; i >= 0; i--) expr = `if(lt(ld(0),${f(u[i + 1])}),${seg(i)},${expr})`;
    return `${k % 2 ? 'H' : 'W'}*(st(0,min(on/${Math.max(1, frames)},1))*0+min(1,max(0,${expr})))`;
  };
  const sides = [0, 1, 2, 3].map((i) => `x${i}='${track(i * 2)}':y${i}='${track(i * 2 + 1)}'`).join(':');
  return `perspective=${sides}:interpolation=cubic:sense=source:eval=frame`;
}

/**
 * A pull-out that ends on much more than the first frame shows. The video model has never seen what
 * comes into view and makes it up: another building in 5 of 5 clips of the book nook's shot 3, the words
 * naming every part included (2026-12-25). The one camera move that gets an end frame (user's go, same day).
 */
export function pullsOut(camera: { kind?: string; zoom: number } | null | undefined): boolean {
  return Boolean(camera && camera.kind !== 'static' && camera.zoom <= -PULL_OUT);
}
/** The reference's camera ends at least this much further back: a quarter less of the picture is the first frame's. */
const PULL_OUT = 0.25;
