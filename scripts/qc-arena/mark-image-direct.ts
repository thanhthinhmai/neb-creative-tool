// The sparkle on Flow's images, measured straight from pictures that still carry it (made with
// FLOW_KEEP_WATERMARK=1), not fitted from the Omni video shape (mark-image.ts): that shape is
// softer than the image mark and left a dark sparkle on very dark pictures (2026-12-16).
//
// Per picture: the background under the mark is a quadratic surface fitted to the ring around it
// (Tukey-weighted, so an edge in the ring counts less). The overlay is obs = bg + a·(c − bg), so over
// many pictures (dark and mid-grey backgrounds give a and c apart) each pixel's a is a least-squares
// fit, and c one value for the whole mark. Pictures of one size only (the mark is placed by the
// short side; one map per short side: lib/render/marks/flow-image.json for 768, flow-image-<short>.json for others).
//   npx tsx scripts/qc-arena/mark-image-direct.ts [--dry] <image>...
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const files = args.filter((a) => a !== '--dry');
const OUT_FOR = (short: number) => (short === 768 ? 'lib/render/marks/flow-image.json' : `lib/render/marks/flow-image-${short}.json`);
const old = JSON.parse(readFileSync('lib/render/marks/flow-image.json', 'utf8')) as { r: number; b: number; w: number; h: number };

const sizeOf = (f: string) => execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).toString().trim().split('\n')[0].split(',').map(Number);
const [W, H] = sizeOf(files[0]);
for (const f of files) if (sizeOf(f).join('x') !== `${W}x${H}`) throw new Error(`${f}: not ${W}x${H}`);
const k = Math.min(W, H) / 720;
const OUT = OUT_FOR(Math.min(W, H));
// The window: the old placement's centre, ±R pixels.
const cx0 = W - (old.r + old.w / 2) * k, cy0 = H - (old.b + old.h / 2) * k;
const R = Math.round(42 * k), S = 2 * R + 1; // the window grows with the picture (44 at 768)
const X0 = Math.round(cx0) - R, Y0 = Math.round(cy0) - R;
const grab = (f: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `format=gray,crop=${S}:${S}:${X0}:${Y0}`, '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
const imgs = files.map(grab);

// Where the mark is: bright detail common to every picture (mean of obs − local median), grown a little.
const n = S * S;
const lift = new Float64Array(n);
for (const img of imgs) {
  const sorted = Array.from(img).sort((a, b) => a - b);
  const med = sorted[n >> 1];
  for (let p = 0; p < n; p++) lift[p] += (img[p] - med) / imgs.length;
}
// Support: inside the radius the sparkle can reach (its arms ~26 px from the centre at 768), plus a margin.
const inMark = new Uint8Array(n);
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (Math.hypot(x - R, y - R) <= 30 * k) inMark[y * S + x] = 1;

function bgSurface(img: ArrayLike<number>): Float64Array {
  // quadratic in x, y over the ring, iteratively reweighted (Tukey, c = 4.685·MAD)
  const feats = (x: number, y: number) => { const u = (x - R) / R, v = (y - R) / R; return [1, u, v, u * u, u * v, v * v]; };
  let w = new Float64Array(n).fill(1);
  let beta = [0, 0, 0, 0, 0, 0];
  for (let it = 0; it < 6; it++) {
    const A = Array.from({ length: 6 }, () => new Array(7).fill(0));
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const p = y * S + x;
      if (inMark[p] || !w[p]) continue;
      const f = feats(x, y);
      for (let i = 0; i < 6; i++) { for (let j = 0; j < 6; j++) A[i][j] += w[p] * f[i] * f[j]; A[i][6] += w[p] * f[i] * img[p]; }
    }
    beta = solve(A) ?? beta;
    const res: number[] = [];
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const p = y * S + x; if (!inMark[p]) res.push(Math.abs(img[p] - dot(beta, feats(x, y)))); }
    res.sort((a, b) => a - b);
    const c = Math.max(1, 4.685 * 1.4826 * res[res.length >> 1]);
    w = new Float64Array(n);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const p = y * S + x; const r = Math.abs(img[p] - dot(beta, feats(x, y))) / c; w[p] = r < 1 ? (1 - r * r) ** 2 : 0; }
  }
  const bg = new Float64Array(n);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) bg[y * S + x] = dot(beta, feats(x, y));
  return bg;
}
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
function solve(m: number[][]): number[] | null {
  const N = m.length;
  for (let c = 0; c < N; c++) {
    let piv = c;
    for (let r = c + 1; r < N; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-9) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < N; r++) { if (r === c) continue; const f = m[r][c] / m[c][c]; for (let q = c; q <= N; q++) m[r][q] -= f * m[c][q]; }
  }
  return m.map((row, i) => row[N] / row[i]);
}

const bgs = imgs.map(bgSurface);
// c: per pixel, y = obs − bg = a·c − a·bg (a line in bg across pictures); pooled over the mark's core.
let sxx = 0, sx = 0, sy = 0, sxy = 0, cnt = 0;
const perPixel: { ac: number; a: number }[] = [];
for (let p = 0; p < n; p++) {
  if (!inMark[p] || lift[p] < 20) continue;
  let Sx = 0, Sy = 0, Sxx = 0, Sxy = 0;
  imgs.forEach((img, i) => { const b = bgs[i][p], yv = img[p] - b; Sx += b; Sy += yv; Sxx += b * b; Sxy += b * yv; });
  const m = imgs.length, den = m * Sxx - Sx * Sx;
  if (den < 1) continue;
  const slope = (m * Sxy - Sx * Sy) / den, icpt = (Sy - slope * Sx) / m;
  perPixel.push({ ac: icpt, a: -slope });
  sxx += Sxx; sx += Sx; sy += Sy; sxy += Sxy; cnt++;
}
const cs = perPixel.filter((q) => q.a > 0.1).map((q) => q.ac / q.a).sort((a, b) => a - b);
const c = cs.length ? Math.min(255, cs[cs.length >> 1]) : 255;
console.log(`${W}x${H}, ${imgs.length} pictures, mark colour c ≈ ${c.toFixed(1)} (${cs.length} core pixels)`);

// a per pixel, c fixed: least squares of y on (c − bg).
const alpha = new Float64Array(n);
for (let p = 0; p < n; p++) {
  if (!inMark[p]) continue;
  let num = 0, den = 0;
  imgs.forEach((img, i) => { const e = c - bgs[i][p]; num += (img[p] - bgs[i][p]) * e; den += e * e; });
  alpha[p] = den > 0 ? Math.max(0, Math.min(0.94, num / den)) : 0;
}
// Noise floor: a below 0.012 is background grain.
for (let p = 0; p < n; p++) if (alpha[p] < 0.012) alpha[p] = 0;
let sa = 0, mx = 0, ax = 0, ay = 0;
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const a = alpha[y * S + x]; sa += a; ax += a * x; ay += a * y; mx = Math.max(mx, a); }
console.log(`peak a ${mx.toFixed(3)}, centre ${(X0 + ax / sa + 0.5).toFixed(2)}, ${(Y0 + ay / sa + 0.5).toFixed(2)} → ${(W - X0 - ax / sa - 0.5).toFixed(1)} / ${(H - Y0 - ay / sa - 0.5).toFixed(1)} px from the right / bottom`);

// In the shared convention: r/b/w/h in 720-short-side units from the bottom-right; alpha on its own S×S grid.
const u = 720 / Math.min(W, H);
const json = { r: (W - X0 - S) * u, b: (H - Y0 - S) * u, w: S * u, h: S * u, c: +c.toFixed(1), src: { w: S, h: S }, alpha: Array.from(alpha, (a) => +a.toFixed(4)), measuredOn: `${W}x${H} directly (${imgs.length} pictures, scripts/qc-arena/mark-image-direct.ts)` };
if (!dry) writeFileSync(OUT, JSON.stringify(json));
console.log(dry ? 'dry: not written' : `saved ${OUT}`, { r: json.r.toFixed(2), b: json.b.toFixed(2), size: json.w.toFixed(2), c: json.c });
// A picture of the map, 4× (for a look).
const big = Buffer.alloc(S * S * 16);
for (let y = 0; y < S * 4; y++) for (let x = 0; x < S * 4; x++) big[y * S * 4 + x] = Math.round(255 * Math.min(1, alpha[(y >> 2) * S + (x >> 2)] / Math.max(mx, 1e-6)));
writeFileSync(`${process.env.TEMP ?? '.'}/flow-image-alpha.pgm`, Buffer.concat([Buffer.from(`P5 ${S * 4} ${S * 4} 255\n`), big]));
