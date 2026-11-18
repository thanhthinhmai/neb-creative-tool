// Find where a second copy of a measured mark sits, and its size: the position / scale whose
// shape best matches the clips' frame-averaged detail (normalised correlation), leaving out the
// first copy's area. Writes omni.json second.dx / dy / scale (gain kept).
//   npx tsx scripts/qc-arena/mark-locate.ts <clip.mp4>...
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const file = 'lib/render/marks/omni.json';
const m = JSON.parse(readFileSync(file, 'utf8'));
const P = m.w;
const S = 140, X0 = m.cx - 40, Y0 = m.cy - 40, n = S * S; // window: first copy near its top-left
const mean = new Float64Array(n);
let F = 0;
for (const clip of process.argv.slice(2)) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-vf', `format=gray,crop=${S}:${S}:${X0}:${Y0}`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  for (let k = 0; k + n <= buf.length; k += n, F++) for (let p = 0; p < n; p++) mean[p] += buf[k + p];
}
for (let p = 0; p < n; p++) mean[p] /= F;
const detail = (img: ArrayLike<number>) => {
  const o = new Float64Array(n);
  for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) { const p = y * S + x; o[p] = img[p] - (img[p - 1] + img[p + 1] + img[p - S] + img[p + S]) / 4; }
  return o;
};
const sample = (x: number, y: number) => {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const a = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= P || yy >= P ? 0 : m.alpha[yy * P + xx]);
  return (a(x0, y0) * (1 - fx) + a(x0 + 1, y0) * fx) * (1 - fy) + (a(x0, y0 + 1) * (1 - fx) + a(x0 + 1, y0 + 1) * fx) * fy;
};
const copy = (ccx: number, ccy: number, scale: number) => {
  const t = new Float64Array(n);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) t[y * S + x] = sample((X0 + x + 0.5 - ccx) / scale + P / 2 - 0.5, (Y0 + y + 0.5 - ccy) / scale + P / 2 - 0.5);
  return t;
};
const first = copy(m.cx, m.cy, 1);
// leave out the first copy, grown by 3 px
const keep = new Uint8Array(n).fill(1);
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (first[y * S + x] > 0.01) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < S && xx >= 0 && xx < S) keep[yy * S + xx] = 0; }
const M = detail(mean);
const corr = (dx: number, dy: number, scale: number) => {
  const T = detail(copy(m.cx + dx, m.cy + dy, scale));
  let mt = 0, mm = 0, tt = 0;
  for (let p = 0; p < n; p++) if (keep[p]) { mt += M[p] * T[p]; mm += M[p] * M[p]; tt += T[p] * T[p]; }
  return mm > 0 && tt > 0 ? mt / Math.sqrt(mm * tt) : 0;
};
let best = { dx: 0, dy: 0, scale: 1, c: -1 };
for (let dy = 26; dy <= 44; dy += 1) for (let dx = 22; dx <= 40; dx += 1) for (const scale of [0.8, 0.85, 0.9, 0.95, 1, 1.05]) { const c = corr(dx, dy, scale); if (c > best.c) best = { dx, dy, scale, c }; }
console.log('coarse', best);
for (const step of [0.5, 0.25, 0.125]) {
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (const [k, d] of [['dx', step], ['dy', step], ['scale', step / 10]] as const)
      for (const dir of [-1, 1]) { const t = { ...best, [k]: best[k] + dir * d }; const c = corr(t.dx, t.dy, t.scale); if (c > best.c) { best = { ...t, c }; moved = true; } }
    if (!moved) break;
  }
}
console.log('fine', best, 'frames', F);
m.second = { ...m.second, dx: +best.dx.toFixed(3), dy: +best.dy.toFixed(3), scale: +best.scale.toFixed(3) };
writeFileSync(file, JSON.stringify(m));
console.log('saved', m.second);
