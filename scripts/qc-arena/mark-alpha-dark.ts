// Measure a semi-transparent corner mark from clips where it sits on a dark, even background:
// per frame the background is the median of the patch border, and a = (observed - bg) / (c - bg).
// Then find where a copy of the same mark sits in other clips (a second sparkle) by matching the
// mark's shape against each clip's averaged detail. Writes lib/render/marks/<name>.json.
//   npx tsx scripts/qc-arena/mark-alpha-dark.ts <name> <cx> <cy> <size> <c> <darkClips,…> [secondClips,…]
// (cx, cy: the mark's centre in a 720×1280 portrait clip; size: the square patch; c: the mark's colour.)
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [name, cxA, cyA, sizeA, cA, darkArg, secondArg] = process.argv.slice(2);
const CX = +cxA, CY = +cyA, P = +sizeA, C = +cA, n = P * P;
const frames = (clip: string, x: number, y: number, s: number) =>
  execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-vf', `fps=8,crop=${s}:${s}:${x}:${y},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
const x0 = CX - P / 2, y0 = CY - P / 2;
const sum = new Float64Array(n);
let used = 0;
for (const clip of darkArg.split(',')) {
  const buf = frames(clip, x0, y0, P);
  for (let f = 0; f < buf.length / n; f++) {
    const fr = buf.subarray(f * n, (f + 1) * n);
    const ring: number[] = [];
    for (let k = 0; k < P; k++) ring.push(fr[k], fr[(P - 1) * P + k], fr[k * P], fr[k * P + P - 1]);
    ring.sort((a, b) => a - b);
    const bg = ring[ring.length >> 1], spread = ring[Math.floor(ring.length * 0.9)] - ring[Math.floor(ring.length * 0.1)];
    if (bg > 60 || spread > 12) continue; // only even, dark backgrounds
    for (let p = 0; p < n; p++) sum[p] += (fr[p] - bg) / (C - bg);
    used++;
  }
}
const alpha = Array.from(sum, (s) => { const a = s / used; return a > 0.03 ? +a.toFixed(3) : 0; });
console.log(name, 'frames used', used, 'max alpha', Math.max(...alpha), 'pixels', alpha.filter((a) => a > 0).length);

// A second copy of the mark: the offset where its shape best matches the clips' averaged detail.
let second: { dx: number; dy: number } | null = null;
if (secondArg) {
  const S = P * 3, sx = CX - P, sy = CY - P, m = S * S;
  const acc = new Float64Array(m);
  let F = 0;
  for (const clip of secondArg.split(',')) {
    const buf = frames(clip, sx, sy, S);
    for (let f = 0; f < buf.length / m; f++, F++) {
      const fr = buf.subarray(f * m, (f + 1) * m);
      for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
        const p = y * S + x;
        acc[p] += fr[p] - (fr[p - 1] + fr[p + 1] + fr[p - S] + fr[p + S]) / 4; // detail that stays put
      }
    }
  }
  // the template's own detail
  const t = new Float64Array(n);
  for (let y = 1; y < P - 1; y++) for (let x = 1; x < P - 1; x++) { const p = y * P + x; t[p] = alpha[p] - (alpha[p - 1] + alpha[p + 1] + alpha[p - P] + alpha[p + P]) / 4; }
  let best = -Infinity;
  for (let dy = 20; dy <= P; dy++) for (let dx = 20; dx <= P; dx++) {
    // from 20 px: closer, the match finds the first mark itself
    let s = 0;
    for (let y = 0; y < P; y++) for (let x = 0; x < P; x++) s += t[y * P + x] * acc[(y + P / 2 + dy) * S + x + P / 2 + dx];
    if (s > best) { best = s; second = { dx, dy }; }
  }
  console.log('second mark offset', second);
}
writeFileSync(`lib/render/marks/${name}.json`, JSON.stringify({ cx: CX, cy: CY, w: P, h: P, c: C, alpha, second }));
const pgm = Buffer.concat([Buffer.from(`P5 ${P} ${P} 255\n`), Buffer.from(alpha.map((a) => Math.min(255, Math.round(a * 400))))]);
writeFileSync(`${process.env.TEMP}/${name}-alpha.pgm`, pgm);
