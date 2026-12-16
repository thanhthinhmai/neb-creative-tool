// The sparkle Flow (Nano Banana) puts on its images: the same shape as the Omni video sparkle
// (lib/render/marks/omni.json), found on still images by shape match (position, scale), then its
// strength by least squares against the patch border on each image. Writes lib/render/marks/flow-image.json
// in the shared convention (r, b, w, h from the bottom-right of a 720-short-side frame).
//   npx tsx scripts/qc-arena/mark-image.ts <image>...   (all the same size, e.g. 768×1376)
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const src = JSON.parse(readFileSync('lib/render/marks/omni.json', 'utf8'));
const P = src.w;
const files = process.argv.slice(2);
const [W, H] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', files[0]]).toString().trim().split('\n')[0].split(',').map(Number);
const S = 140, X0 = W - S - 30, Y0 = H - S - 30, n = S * S; // the corner window
const imgs = files.map((f) => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `format=gray,crop=${S}:${S}:${X0}:${Y0}`, '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 }));
const sample = (x: number, y: number) => {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const a = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= P || yy >= P ? 0 : src.alpha[yy * P + xx]);
  return (a(x0, y0) * (1 - fx) + a(x0 + 1, y0) * fx) * (1 - fy) + (a(x0, y0 + 1) * (1 - fx) + a(x0 + 1, y0 + 1) * fx) * fy;
};
const copy = (cx: number, cy: number, scale: number) => {
  const t = new Float64Array(n);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) t[y * S + x] = sample((X0 + x + 0.5 - cx) / scale + P / 2 - 0.5, (Y0 + y + 0.5 - cy) / scale + P / 2 - 0.5);
  return t;
};
const detail = (img: ArrayLike<number>) => {
  const o = new Float64Array(n);
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const p = y * S + x; o[p] = img[p] - (img[p - 1] + img[p + 1] + img[p - S] + img[p + S]) / 4; }
  return o;
};
const D = imgs.map(detail);
const corr = (cx: number, cy: number, scale: number) => {
  const T = detail(copy(cx, cy, scale));
  let total = 0;
  for (const M of D) { let mt = 0, mm = 0, tt = 0; for (let p = 0; p < n; p++) { mt += M[p] * T[p]; mm += M[p] * M[p]; tt += T[p] * T[p]; } total += mm > 0 && tt > 0 ? mt / Math.sqrt(mm * tt) : 0; }
  return total / D.length;
};
// Centres 80–145 px in from the corner: 97 until December 2026, ~128 since (coarse pass, then refined below).
let best = { cx: W - 97, cy: H - 97, scale: 1.15, c: -1 };
for (let cy = H - 145; cy <= H - 80; cy += 2) for (let cx = W - 145; cx <= W - 80; cx += 2) for (const scale of [0.8, 0.9, 1, 1.1, 1.2, 1.3]) { const c = corr(cx, cy, scale); if (c > best.c) best = { cx, cy, scale, c }; }
for (const step of [0.5, 0.25, 0.125]) for (let pass = 0; pass < 6; pass++) {
  let moved = false;
  for (const [k, d] of [['cx', step], ['cy', step], ['scale', step / 10]] as const) for (const dir of [-1, 1]) { const t = { ...best, [k]: best[k] + dir * d }; const c = corr(t.cx, t.cy, t.scale); if (c > best.c) { best = { ...t, c }; moved = true; } }
  if (!moved) break;
}
console.log('found', best);
// strength: obs − bg ≈ g·a·(255 − bg) on the mark's pixels, bg = the window border's median per image
const A = copy(best.cx, best.cy, best.scale);
let num = 0, den = 0;
for (const img of imgs) {
  const ring: number[] = [];
  for (let k = 0; k < S; k++) ring.push(img[k], img[(S - 1) * S + k], img[k * S], img[k * S + S - 1]);
  ring.sort((a, b) => a - b);
  const bg = ring[ring.length >> 1];
  if (bg > 200) continue;
  for (let p = 0; p < n; p++) if (A[p] > 0.1) { const e = A[p] * (255 - bg); num += (img[p] - bg) * e; den += e * e; }
}
const gain = num / den;
console.log('strength gain', gain.toFixed(3));
// write in the shared convention: 720-short-side units from the bottom-right
const k = 720 / Math.min(W, H);
const w = Math.ceil(P * best.scale) + 2;
const alpha: number[] = [];
const left = best.cx - w / 2, top = best.cy - w / 2;
for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { const a = gain * sample((left + x + 0.5 - best.cx) / best.scale + P / 2 - 0.5, (top + y + 0.5 - best.cy) / best.scale + P / 2 - 0.5); alpha.push(a > 0.01 ? +Math.min(0.94, a).toFixed(4) : 0); }
// alpha stays in source pixels; r/b/w/h scaled so place() maps it back on this size exactly
writeFileSync('lib/render/marks/flow-image.json', JSON.stringify({ r: (W - left - w) * k, b: (H - top - w) * k, w: w * k, h: w * k, c: 255, src: { w, h: w }, alpha, measuredOn: `${W}x${H}` }));
console.log('saved flow-image.json', { r: ((W - left - w) * k).toFixed(2), b: ((H - top - w) * k).toFixed(2), size: (w * k).toFixed(2) });
