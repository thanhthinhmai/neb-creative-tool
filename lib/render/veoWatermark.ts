import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FfmpegError, run } from './ffmpeg';
import veoMark from './marks/veo.json';
import omniMark from './marks/omni.json';
import imageMark from './marks/flow-image.json';
import imageMark756 from './marks/flow-image-756.json';
import imageMark864 from './marks/flow-image-864.json';
import imageMark896 from './marks/flow-image-896.json';
import imageMark1024 from './marks/flow-image-1024.json';

/**
 * The marks Flow burns into its clips, taken out again (FLOW_KEEP_WATERMARK=1 keeps them).
 *
 * Each mark is a fixed, semi-transparent white-ish overlay: observed = (1 − a)·background + a·c.
 * With its alpha map `a` and colour `c` measured once (scripts/qc-arena/mark-alpha.ts and
 * mark-alpha-dark.ts → lib/render/marks/*.json), the background comes back exactly:
 * background = (observed − a·c) / (1 − a) — no smear, unlike filling the box from its
 * edges (delogo, kept only as the fallback). Traced 2026-11-18 on every Flow video model:
 * - Veo 3.1 Lite / Fast / Quality: a small "Veo" 16–37 px in from the right, 16–26 px up
 *   from the bottom (720-pixel short side), colour ≈ 250, alpha up to 0.69.
 * - Omni 1.1 / 1.2 Flash: a grey four-point sparkle centred 120 px in from the right and
 *   the bottom, alpha 0.30 (measured again 2026-12-28, mark-remeasure.ts: the first map
 *   read 7% weak and left a faint star on dark backdrops); clips made with start + end frame carry a second one 29.1 / 34.5 px
 *   further down-right, 6% smaller (marks/omni.json second, found by shape match:
 *   scripts/qc-arena/mark-locate.ts).
 * Marks sit the same distance from the bottom-right corner in portrait and landscape; sizes
 * scale with the short side. Each mark is looked for (present) before it is taken out (some downloads
 * have none: an old UI download, a single-frame Omni clip has no second sparkle) — taking
 * out a mark that is not there would leave a dark ghost. Grok clips carry no mark.
 */

/**
 * One mark: placed r / b from the right / bottom, w × h big, in pixels of a 720-pixel short side;
 * its alpha map is `grid` cells across (w × h when not given — the measured pixels).
 */
interface Mark { r: number; b: number; w: number; h: number; c: number; alpha: number[]; grid?: { w: number; h: number } }

const VEO: Mark[] = [veoMark as Mark];
const OMNI: Mark[] = (() => {
  const m = omniMark as { cx: number; cy: number; w: number; h: number; c: number; alpha: number[]; second: { dx: number; dy: number; gain?: number; scale?: number } | null };
  const first = { r: 720 - m.cx - m.w / 2, b: 1280 - m.cy - m.h / 2, w: m.w, h: m.h, c: m.c, alpha: m.alpha };
  if (!m.second) return [first];
  // The second sparkle: the same shape, a little smaller (scale) and its own strength (gain),
  // resampled about the patch centre.
  const { gain = 1, scale = 1 } = m.second;
  const alpha = m.alpha.map((_, k) => {
    const x = ((k % m.w) - (m.w - 1) / 2) / scale + (m.w - 1) / 2;
    const y = (Math.floor(k / m.w) - (m.h - 1) / 2) / scale + (m.h - 1) / 2;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= m.w || y0 + 1 >= m.h) return 0;
    const fx = x - x0, fy = y - y0, a = (xx: number, yy: number) => m.alpha[yy * m.w + xx];
    return gain * ((a(x0, y0) * (1 - fx) + a(x0 + 1, y0) * fx) * (1 - fy) + (a(x0, y0 + 1) * (1 - fx) + a(x0 + 1, y0 + 1) * fx) * fy);
  });
  return [first, { ...first, r: first.r - m.second.dx, b: first.b - m.second.dy, alpha }];
})();

export const marksFor = (model?: string | null): Mark[] => (/omni/i.test(model ?? '') ? OMNI : VEO);

/**
 * The sparkle on Flow's images (Nano Banana): a four-point star ~50 px wide, centred 128 px in
 * from the right and the bottom of a 768-pixel short side (97 px until December 2026, when Flow
 * moved it), colour ≈ 252, alpha up to ≈ 0.33. Measured straight from marked pictures
 * (scripts/qc-arena/mark-image-direct.ts), one map per short side Flow makes (2026-12-16):
 * 768 (Nano Banana 2.1 / 2 Lite at 9:16 and 16:9), 756 (Nano Banana 3, 9:16 and 16:9),
 * 1024 (1:1, both), 864 (Nano Banana 3, 3:4: 864×1152) and 896 (Nano Banana 2.1, 4:3: 1200×896).
 * One map scaled to another size left a sparkle outline a pixel off; the Omni video shape used before (mark-image.ts) was softer
 * than this mark and left one on very dark pictures.
 * Taken out before the image is saved: a frame that keeps it hands it to the video model,
 * which animates it with the picture (the "second sparkle" seen on start + end frame clips
 * made from Flow frames), where no fixed mask can follow it any more.
 */
const IMAGE_MAPS: { short: number; mark: Mark }[] = [imageMark, imageMark756, imageMark864, imageMark896, imageMark1024].map((json) => {
  const m = json as { r: number; b: number; w: number; h: number; c: number; alpha: number[]; src: { w: number; h: number }; measuredOn: string };
  const [w, h] = m.measuredOn.split(' ')[0].split('x').map(Number);
  return { short: Math.min(w, h), mark: { r: m.r, b: m.b, w: m.w, h: m.h, c: m.c, alpha: m.alpha, grid: m.src } };
});

/** The image mark for a picture of this size: the map measured on its short side, else the nearest. */
function imageMarks(size: { w: number; h: number }): Mark[] {
  const short = Math.min(size.w, size.h);
  return [IMAGE_MAPS.reduce((a, b) => (Math.abs(b.short - short) < Math.abs(a.short - short) ? b : a)).mark];
}

/** A mark placed on a frame of this size: top-left, size, and its alpha resampled (bilinear) to that size. */
function place(mark: Mark, size: { w: number; h: number }): { x: number; y: number; w: number; h: number; alpha: Float32Array } {
  const k = Math.min(size.w, size.h) / 720;
  // Exact (fractional) top-left; the patch is laid on whole pixels with a pixel to spare, and
  // the alpha is sampled at the sub-pixel offset (the second sparkle sits 30.1 / 35.5 px away).
  const fxTop = size.w - (mark.r + mark.w) * k;
  const fyTop = size.h - (mark.b + mark.h) * k;
  const x = Math.floor(fxTop) - 1;
  const y = Math.floor(fyTop) - 1;
  const w = Math.ceil(mark.w * k) + 3;
  const h = Math.ceil(mark.h * k) + 3;
  const alpha = new Float32Array(w * h);
  const gw = mark.grid?.w ?? mark.w, gh = mark.grid?.h ?? mark.h;
  const at = (xx: number, yy: number) => (xx < 0 || yy < 0 || xx >= gw || yy >= gh ? 0 : mark.alpha[yy * gw + xx]);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const sx = ((x + i + 0.5 - fxTop) / k) * (gw / mark.w) - 0.5;
      const sy = ((y + j + 0.5 - fyTop) / k) * (gh / mark.h) - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      alpha[j * w + i] = (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    }
  return { x, y, w, h, alpha };
}

/** The delogo boxes of the fallback: each mark's area. */
export function markFilters(size: { w: number; h: number }, marks: Mark[]): string[] {
  return marks.map((mark) => {
    const p = place(mark, size);
    const x = Math.max(1, Math.min(size.w - p.w - 2, p.x));
    const y = Math.max(1, Math.min(size.h - p.h - 2, p.y));
    return `delogo=x=${x}:y=${y}:w=${Math.min(p.w, size.w - x - 2)}:h=${Math.min(p.h, size.h - y - 2)}`;
  });
}

/** Width × height of the first video stream, from ffmpeg's own banner (no ffprobe is shipped). */
async function frameSize(file: string): Promise<{ w: number; h: number } | null> {
  const banner = await run(['-i', file]).catch((e: FfmpegError) => e.stderr ?? '');
  const m = banner.match(/Video:.*?, (\d{2,5})x(\d{2,5})/);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/**
 * Is this placed mark in the clip? The mark stays put while the picture moves: averaged
 * over two dozen frames the background's detail blurs away and the mark's edges remain.
 * The averaged detail must match the mark's own shape (normalised correlation). A check
 * against the patch border (tried first) failed on textured wood, where the mark's core
 * was darker than the border.
 *
 * Detail that moves little (jersey stripes, stitching) stays in the average and drowns the
 * match: 18 clips kept a plain star at 0.13–0.31 (untouched originals, November–December
 * 2026). There the place tells: the shape is tried up to LOOK pixels to every side too, and a
 * real mark matches best exactly where it belongs, clearly better than anywhere else.
 */
const LOOK = 14;
/** Frames averaged, four a second: the whole of the longest clip Flow makes. */
const PROBE_FRAMES = 40;
/** A weak match counts from here (clips without a mark: 0.05 at most)… */
const WEAK = 0.09;
/** …when it beats the best match elsewhere by this much (marked: 1.3 or more; unmarked: 1.0 at most). */
const CLEARER = 1.2;

async function present(src: string, dir: string, p: ReturnType<typeof place>, tag: string, size: { w: number; h: number }, image = false, c = 255): Promise<{ found: boolean; scale: number }> {
  const raw = path.join(dir, `probe-${tag}.gray`);
  // A still image is one 0.04 s frame: fps=4 would make none of it.
  // Grey before the crop: on 4:2:0 video ffmpeg rounds an odd crop width and position to even,
  // and the rows then come back misaligned.
  await run(['-i', src, '-vf', `${image ? '' : 'fps=4,'}format=gray,crop=${p.w}:${p.h}:${p.x}:${p.y}`, '-frames:v', String(PROBE_FRAMES), '-f', 'rawvideo', raw]);
  const buf = await readFile(raw);
  const n = p.w * p.h;
  const frames = Math.floor(buf.length / n);
  if (!frames) return { found: false, scale: 0 };
  const mean = new Float64Array(n);
  for (let k = 0; k < frames * n; k++) mean[k % n] += buf[k] / frames;
  const M = detail(mean, p.w, p.h), T = detail(p.alpha, p.w, p.h);
  let mt = 0, mm = 0, tt = 0;
  for (let k = 0; k < n; k++) { mt += M[k] * T[k]; mm += M[k] * M[k]; tt += T[k] * T[k]; }
  const corr = mm > 0 && tt > 0 ? mt / Math.sqrt(mm * tt) : 0;
  if (!image) {
    const around = corr > 0.3 || corr < WEAK ? 0 : await matchElsewhere(src, dir, p, tag, size);
    const found = corr > 0.3 || (corr >= WEAK && corr >= CLEARER * around);
    if (process.env.MARK_DEBUG) console.log(`[mark] ${tag} at ${p.x},${p.y}: shape match ${corr.toFixed(2)}, elsewhere ${around.toFixed(2)} → ${found ? 'taken out' : 'left'}`);
    if (corr > 0.3) return { found, scale: 1 };
    // A clip cleaned before with the weaker map keeps a trace of the mark: only the trace is taken out.
    const left = await traceOf(src, dir, p, tag, c);
    if (left !== null && process.env.MARK_DEBUG) console.log(`[mark] ${tag}: a trace, strength ${left.toFixed(2)}`);
    return left !== null ? { found: true, scale: left } : { found, scale: 1 };
  }
  // A still image. The edge match above missed the sparkle on light, textured pictures (sand
  // drawn with strokes: match 0.1, the mark left in plain sight, 2026-11-21 real frames) —
  // the strokes' edges drown the mark's soft ones. Here the whole patch is fitted instead:
  // brightness = plane (the background's slope) + g·a, by least squares, and the mark is
  // there when the a-term explains the patch (partial correlation), at strength g / (c − bg).
  const fit = fitMark(mean, p);
  const lift = c - fit.bg;
  // Capped at the measured map (1): no real frame needed more, and texture under the mark
  // inflated the fit on sand (1.2, a dark smudge left where the mark was).
  const scale = lift > 6 ? Math.max(0, Math.min(1, fit.g / lift)) : 0;
  // Fit and strength together: a real sparkle read 0.21 (half behind a glove) to 0.47 (sand);
  // a bright bar crossing a picture without one fitted 0.48 at strength 0.16 (0.08), nothing
  // else over 0.13 (37 unmarked pictures, 2026-11-21).
  const found = (corr > 0.3 && scale > 0.15) || (fit.r > 0.2 && fit.r * scale > 0.17);
  if (process.env.MARK_DEBUG)
    console.log(`[mark] image ${tag} at ${p.x},${p.y}: edge match ${corr.toFixed(2)}, fit ${fit.r.toFixed(2)}, background ${fit.bg.toFixed(0)}, strength ${scale.toFixed(2)} → ${found ? 'taken out' : 'left'}`);
  return { found, scale };
}

/** Each pixel against its four neighbours: edges and texture, without the slow shading. */
function detail(img: ArrayLike<number>, w: number, h: number): Float64Array {
  const o = new Float64Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const at = y * w + x;
      o[at] = img[at] - (img[at - 1] + img[at + 1] + img[at - w] + img[at + w]) / 4;
    }
  return o;
}

/** The mark's best shape match 5 to LOOK pixels away from its place, in the clip's average. */
async function matchElsewhere(src: string, dir: string, p: ReturnType<typeof place>, tag: string, size: { w: number; h: number }): Promise<number> {
  const x0 = Math.max(0, p.x - LOOK), y0 = Math.max(0, p.y - LOOK);
  const w = Math.min(size.w, p.x + p.w + LOOK) - x0, h = Math.min(size.h, p.y + p.h + LOOK) - y0;
  const raw = path.join(dir, `around-${tag}.gray`);
  await run(['-i', src, '-vf', `fps=4,format=gray,crop=${w}:${h}:${x0}:${y0}`, '-frames:v', String(PROBE_FRAMES), '-f', 'rawvideo', raw]);
  const buf = await readFile(raw);
  const frames = Math.floor(buf.length / (w * h));
  const mean = new Float64Array(w * h);
  for (let k = 0; k < frames * w * h; k++) mean[k % (w * h)] += buf[k] / frames;
  const M = detail(mean, w, h), T = detail(p.alpha, p.w, p.h);
  let tt = 0;
  for (const v of T) tt += v * v;
  let best = 0;
  for (let y = 0; y + p.h <= h; y++)
    for (let x = 0; x + p.w <= w; x++) {
      if (Math.abs(x0 + x - p.x) < 5 && Math.abs(y0 + y - p.y) < 5) continue;
      let mt = 0, mm = 0;
      for (let j = 1; j < p.h - 1; j++)
        for (let i = 1; i < p.w - 1; i++) {
          const v = M[(y + j) * w + x + i];
          mt += v * T[j * p.w + i];
          mm += v * v;
        }
      if (mm > 0) best = Math.max(best, mt / Math.sqrt(mm * tt));
    }
  return best;
}

/**
 * The strength of a trace of the mark left by an earlier cleaning (0.04–0.5 of the whole mark),
 * read on the frames where the backdrop behind it is calm and dark (where a trace shows);
 * null when there is none to read. Twelve frames a second: a clip had such a backdrop for its
 * first moment only.
 */
async function traceOf(src: string, dir: string, p: ReturnType<typeof place>, tag: string, c: number): Promise<number | null> {
  const n = p.w * p.h;
  const raw = path.join(dir, `trace-${tag}.gray`);
  await run(['-i', src, '-vf', `fps=12,format=gray,crop=${p.w}:${p.h}:${p.x}:${p.y}`, '-frames:v', String(PROBE_FRAMES * 3), '-f', 'rawvideo', raw]);
  const buf = await readFile(raw);
  const frames = Math.floor(buf.length / n);
  const seen: { strength: number; r: number }[] = [];
  for (let f = 0; f < frames; f++) {
    const fit = fitMark(buf.subarray(f * n, (f + 1) * n), p);
    const lift = c - fit.bg;
    if (fit.noise <= 2 && lift > 150) seen.push({ strength: fit.g / lift, r: fit.r });
  }
  if (seen.length < 3) return null;
  const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
  const strength = mid(seen.map((s) => s.strength)), r = mid(seen.map((s) => s.r));
  if (process.env.MARK_DEBUG) console.log(`[mark] calm frames ${seen.length}, strength ${strength.toFixed(3)}, fit ${r.toFixed(2)}`);
  return strength >= 0.04 && strength < 0.5 && r > 0.75 ? strength : null;
}

/**
 * brightness ≈ background surface (quadratic in x, y) + g·alpha over the patch, by
 * iteratively reweighted least squares: pixels far off the fit (Tukey) count less each round,
 * so an object edge crossing the patch (a glove next to the sparkle, 2026-11-21: plain least
 * squares read strength 0 and left the mark) does not decide the background. Returns g, how
 * much of the patch the mark explains (r, signed: the share of the background-only error it
 * removes, as a correlation), the background level under the mark's centre, and how far a middling pixel is off the fit (noise).
 */
function fitMark(img: ArrayLike<number>, p: ReturnType<typeof place>): { g: number; r: number; bg: number; noise: number } {
  const n = p.w * p.h;
  const feats = (k: number) => {
    const x = (k % p.w) / p.w - 0.5;
    const y = Math.floor(k / p.w) / p.h - 0.5;
    return [1, x, y, x * x, y * y, x * y, p.alpha[k]];
  };
  const F = Array.from({ length: n }, (_, k) => feats(k));
  const w = new Float64Array(n).fill(1);
  const fit = (cols: number) => {
    const A = Array.from({ length: cols }, () => new Array<number>(cols + 1).fill(0));
    for (let k = 0; k < n; k++) {
      if (!w[k]) continue;
      const x = F[k];
      for (let i = 0; i < cols; i++) {
        A[i][cols] += w[k] * x[i] * img[k];
        for (let j = 0; j < cols; j++) A[i][j] += w[k] * x[i] * x[j];
      }
    }
    return gauss(A);
  };
  const resid = (beta: number[], cols: number, k: number) => {
    let v = 0;
    for (let i = 0; i < cols; i++) v += beta[i] * F[k][i];
    return img[k] - v;
  };
  let beta: number[] | null = null;
  let noise = 0;
  for (let round = 0; round < 6; round++) {
    beta = fit(7);
    if (!beta) return { g: 0, r: 0, bg: 128, noise: Infinity };
    const e = Array.from({ length: n }, (_, k) => resid(beta!, 7, k));
    const abs = e.map(Math.abs).sort((a, b) => a - b);
    noise = 1.4826 * abs[Math.floor(n / 2)];
    const scale = Math.max(1, noise) * 4.685;
    for (let k = 0; k < n; k++) w[k] = Math.abs(e[k]) < scale ? (1 - (e[k] / scale) ** 2) ** 2 : 0;
  }
  if (!beta) return { g: 0, r: 0, bg: 128, noise: Infinity };
  // The same weights, the background alone: how much error the mark term takes away.
  const bgOnly = fit(6);
  let full = 0, base = 0;
  for (let k = 0; k < n; k++) {
    full += w[k] * resid(beta, 7, k) ** 2;
    if (bgOnly) base += w[k] * resid(bgOnly, 6, k) ** 2;
  }
  const share = base > 0 ? Math.max(0, 1 - full / base) : 0;
  return { g: beta[6], r: Math.sign(beta[6]) * Math.sqrt(share), bg: beta[0], noise };
}

/** Gaussian elimination with partial pivoting on an augmented matrix; null when singular. */
function gauss(m: number[][]): number[] | null {
  const n = m.length;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-9) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** The clip with Flow's mark (Veo or Omni, by model) taken out; the original bytes when that cannot be done. */
export function removeVeoWatermark(data: Buffer, ext: string, model?: string | null): Promise<Buffer> {
  return takeOut(data, ext || 'mp4', () => marksFor(model), false);
}

/** A Flow image with its sparkle taken out (same ext); the original bytes when that cannot be done. */
export function removeFlowImageMark(data: Buffer, ext: string): Promise<Buffer> {
  return takeOut(data, ext || 'jpg', imageMarks, true);
}

async function takeOut(data: Buffer, ext: string, marksOf: (size: { w: number; h: number }) => Mark[], image: boolean): Promise<Buffer> {
  if (/^(1|true|yes)$/i.test(process.env.FLOW_KEEP_WATERMARK ?? '')) return data;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'veo-wm-'));
  const src = path.join(dir, `in.${ext}`);
  const outExt = image ? (/png/i.test(ext) ? 'png' : 'jpg') : 'mp4';
  const out = path.join(dir, `out.${outExt}`);
  const encode = image
    ? ['-frames:v', '1', ...(outExt === 'jpg' ? ['-q:v', '1'] : []), out]
    : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out];
  try {
    await writeFile(src, data);
    const size = await frameSize(src);
    if (!size) throw new Error('could not read the frame size');
    const marks = marksOf(size);
    try {
      // One alpha mask the size of the frame (B = a·255), only where a mark was found.
      const mask = new Uint8Array(size.w * size.h);
      let found = 0;
      for (const [i, mark] of marks.entries()) {
        const p = place(mark, size);
        if (p.x < 0 || p.y < 0 || p.x + p.w > size.w || p.y + p.h > size.h) continue;
        const probe = await present(src, dir, p, String(i), size, image, mark.c);
        if (!probe.found) continue;
        found++;
        for (let j = 0; j < p.h; j++)
          for (let k = 0; k < p.w; k++) {
            const at = (p.y + j) * size.w + p.x + k;
            mask[at] = Math.min(240, Math.max(mask[at], Math.round(p.alpha[j * p.w + k] * probe.scale * 255)));
          }
      }
      if (!found) return data;
      const pgm = (px: Uint8Array) => Buffer.concat([Buffer.from(`P5 ${size.w} ${size.h} 255\n`), Buffer.from(px)]);
      const maskFile = path.join(dir, 'mask.pgm');
      await writeFile(maskFile, pgm(mask));
      // Undoing a dense mark multiplies the video's compression noise by 1/(1 − a) (×3 in the
      // "Veo" letters): left alone it shows as speckles in the mark's shape. So the restored
      // pixels are blended with a lightly blurred copy, as much as the mark was dense,
      // over the mark grown by a pixel.
      const soft = new Uint8Array(mask.length);
      for (let y = 1; y < size.h - 1; y++)
        for (let x = 1; x < size.w - 1; x++) {
          const at = y * size.w + x;
          const m = Math.max(mask[at], mask[at - 1], mask[at + 1], mask[at - size.w], mask[at + size.w]);
          soft[at] = Math.min(255, Math.round(m * 3));
        }
      const softFile = path.join(dir, 'soft.pgm');
      await writeFile(softFile, pgm(soft));
      const c = marks[0].c;
      // background = (observed − a·c) / (1 − a), a = B/255, on every RGB plane.
      const expr = `if(gt(B\\,0)\\,clip((A-B*${c}/255)/(1-B/255)\\,0\\,255)\\,A)`;
      // The masks are single pictures, held for every frame (framesync repeatlast): a looped
      // image input with -shortest dropped the clip's last 2 frames.
      await run([
        '-i', src, '-i', maskFile, '-i', softFile,
        '-filter_complex',
        `[0:v]format=gbrp[v];[1:v]format=gbrp[m];[2:v]format=gbrp,gblur=sigma=1[s];` +
          `[v][m]blend=all_expr='${expr}':repeatlast=1,split[r][r2];[r2]gblur=sigma=1.6[bl];[r][bl][s]maskedmerge[o]`,
        '-map', '[o]', ...(image ? [] : ['-map', '0:a?', '-fps_mode', 'passthrough']), ...encode,
      ]);
    } catch (err) {
      // The fallback: fill each mark's box from its edges.
      console.warn(`[flow] mark not taken out by its alpha map (${err instanceof Error ? err.message.slice(0, 160) : err}) — filling its box instead`);
      await run(['-i', src, '-map', '0:v:0', ...(image ? [] : ['-map', '0:a?']), '-vf', markFilters(size, marks).join(','), ...encode]);
    }
    return await readFile(out);
  } catch (err) {
    console.warn(`[flow] mark not removed, keeping the ${image ? 'image' : 'clip'} as it came: ${err instanceof Error ? err.message.slice(0, 200) : err}`);
    return data;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** For the measuring scripts (scripts/qc-arena): where the image mark lands on a picture. */
export const imageMarkAt = (size: { w: number; h: number }) => { const m = imageMarks(size)[0]; return { ...place(m, size), c: m.c }; };
