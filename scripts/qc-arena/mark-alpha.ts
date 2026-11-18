// Measure Flow's corner mark (a fixed, semi-transparent overlay) from untouched downloads, for
// lib/render/veoWatermark.ts reverse blending: per pixel, observed = (1 - a)·background + a·c.
// Across many frames the background moves while the mark stays, so a per-pixel least-squares fit of
// observed against a background estimate (the same frame with the mark box filled in by delogo)
// gives slope 1 - a and intercept a·c. Writes lib/render/marks/<name>.json.
//   npx tsx scripts/qc-arena/mark-alpha.ts <name> <r> <b> <w> <h> <boxes "r,b,w,h;…"> <clip.mp4>...
// (r, b, w, h: the patch measured, in pixels from the bottom-right of a 720-wide portrait clip;
//  boxes: the delogo boxes used for the background estimate, same convention.)
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [name, r, b, w, h, boxesArg, ...clips] = process.argv.slice(2);
const R = +r, B = +b, PW = +w, PH = +h;
const boxes = boxesArg.split(';').map((s) => s.split(',').map(Number));
const n = PW * PH;
// sums per pixel for the fit obs = s·bg + i
const Sx = new Float64Array(n), Sy = new Float64Array(n), Sxx = new Float64Array(n), Sxy = new Float64Array(n), N = new Float64Array(n);
for (const clip of clips) {
  const [W, H] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', clip]).toString().trim().split('\n')[0].split(',').map(Number);
  if (W !== 720 || H !== 1280) { console.log('skip (size)', clip, W, H); continue; }
  const crop = `crop=${PW}:${PH}:${W - R - PW}:${H - B - PH}`;
  const delogo = boxes.map(([br, bb, bw, bh]) => `delogo=x=${W - br - bw}:y=${H - bb - bh}:w=${bw}:h=${bh}`).join(',');
  const grab = (vf: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-vf', `fps=6,${vf},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  const obs = grab(crop), bg = grab(`${delogo},${crop}`);
  const frames = Math.min(obs.length, bg.length) / n;
  for (let f = 0; f < frames; f++)
    for (let p = 0; p < n; p++) {
      const x = bg[f * n + p], y = obs[f * n + p];
      Sx[p] += x; Sy[p] += y; Sxx[p] += x * x; Sxy[p] += x * y; N[p]++;
    }
  console.log('used', clip, frames, 'frames');
}
const alpha: number[] = [], level: number[] = [];
for (let p = 0; p < n; p++) {
  const d = N[p] * Sxx[p] - Sx[p] * Sx[p];
  let s = d > 1e-6 ? (N[p] * Sxy[p] - Sx[p] * Sy[p]) / d : 1;
  s = Math.min(1, Math.max(0.2, s));
  const i = (Sy[p] - s * Sx[p]) / N[p];
  const a = 1 - s;
  // noise outside the mark: no mark there
  const keep = a > 0.04 && i > 4;
  alpha.push(keep ? +a.toFixed(3) : 0);
  level.push(keep ? +(i / a).toFixed(1) : 0);
}
const core = alpha.map((a, k) => [a, level[k]]).filter(([a]) => a > 0.2);
const c = core.length ? core.map(([, l]) => l).sort((x, y) => x - y)[Math.floor(core.length / 2)] : 255;
writeFileSync(`lib/render/marks/${name}.json`, JSON.stringify({ r: R, b: B, w: PW, h: PH, c: +c.toFixed(1), alpha }));
console.log(name, 'pixels with mark', alpha.filter((a) => a > 0).length, 'max alpha', Math.max(...alpha), 'colour', c.toFixed(1));
// a picture of the alpha map to look at
const pgm = Buffer.concat([Buffer.from(`P5 ${PW} ${PH} 255\n`), Buffer.from(alpha.map((a) => Math.round(a * 255)))]);
writeFileSync(`${process.env.TEMP}/${name}-alpha.pgm`, pgm);
