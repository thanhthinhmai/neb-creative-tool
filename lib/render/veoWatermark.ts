import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FfmpegError, run } from './ffmpeg';
import veoMark from './marks/veo.json';
import omniMark from './marks/omni.json';
import imageMark from './marks/flow-image.json';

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
 *   the bottom, alpha ≈ 0.3; clips made with start + end frame carry a second one 29.1 / 34.5 px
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
 * The sparkle on Flow's images (Nano Banana): the Omni shape, 48 px wide on a 768×1376 image,
 * centred 97 px in from the right and the bottom, alpha ≈ 0.35 (scripts/qc-arena/mark-image.ts).
 * Taken out before the image is saved: a frame that keeps it hands it to the video model,
 * which animates it with the picture (the "second sparkle" seen on start + end frame clips
 * made from Flow frames), where no fixed mask can follow it any more.
 */
const IMAGE: Mark[] = (() => {
  const m = imageMark as { r: number; b: number; w: number; h: number; c: number; alpha: number[]; src: { w: number; h: number } };
  return [{ r: m.r, b: m.b, w: m.w, h: m.h, c: m.c, alpha: m.alpha, grid: m.src }];
})();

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
 */
async function present(src: string, dir: string, p: ReturnType<typeof place>, tag: string, image = false): Promise<boolean> {
  const raw = path.join(dir, `probe-${tag}.gray`);
  // A still image is one 0.04 s frame: fps=4 would make none of it.
  // Grey before the crop: on 4:2:0 video ffmpeg rounds an odd crop width and position to even,
  // and the rows then come back misaligned.
  await run(['-i', src, '-vf', `${image ? '' : 'fps=4,'}format=gray,crop=${p.w}:${p.h}:${p.x}:${p.y}`, '-frames:v', '24', '-f', 'rawvideo', raw]);
  const buf = await readFile(raw);
  const n = p.w * p.h;
  const frames = Math.floor(buf.length / n);
  if (!frames) return false;
  const mean = new Float64Array(n);
  for (let k = 0; k < frames * n; k++) mean[k % n] += buf[k] / frames;
  const detail = (img: ArrayLike<number>) => {
    const o = new Float64Array(n);
    for (let y = 1; y < p.h - 1; y++)
      for (let x = 1; x < p.w - 1; x++) {
        const at = y * p.w + x;
        o[at] = img[at] - (img[at - 1] + img[at + 1] + img[at - p.w] + img[at + p.w]) / 4;
      }
    return o;
  };
  const M = detail(mean), T = detail(p.alpha);
  let mt = 0, mm = 0, tt = 0;
  for (let k = 0; k < n; k++) { mt += M[k] * T[k]; mm += M[k] * M[k]; tt += T[k] * T[k]; }
  const corr = mm > 0 && tt > 0 ? mt / Math.sqrt(mm * tt) : 0;
  if (process.env.MARK_DEBUG) console.log(`[mark] ${tag} at ${p.x},${p.y}: shape match ${corr.toFixed(2)}`);
  return corr > 0.3;
}

/** The clip with Flow's mark (Veo or Omni, by model) taken out; the original bytes when that cannot be done. */
export function removeVeoWatermark(data: Buffer, ext: string, model?: string | null): Promise<Buffer> {
  return takeOut(data, ext || 'mp4', marksFor(model), false);
}

/** A Flow image with its sparkle taken out (same ext); the original bytes when that cannot be done. */
export function removeFlowImageMark(data: Buffer, ext: string): Promise<Buffer> {
  return takeOut(data, ext || 'jpg', IMAGE, true);
}

async function takeOut(data: Buffer, ext: string, marks: Mark[], image: boolean): Promise<Buffer> {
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
    try {
      // One alpha mask the size of the frame (B = a·255), only where a mark was found.
      const mask = new Uint8Array(size.w * size.h);
      let found = 0;
      for (const [i, mark] of marks.entries()) {
        const p = place(mark, size);
        if (p.x < 0 || p.y < 0 || p.x + p.w > size.w || p.y + p.h > size.h) continue;
        if (!(await present(src, dir, p, String(i), image))) continue;
        found++;
        for (let j = 0; j < p.h; j++)
          for (let k = 0; k < p.w; k++) {
            const at = (p.y + j) * size.w + p.x + k;
            mask[at] = Math.min(240, Math.max(mask[at], Math.round(p.alpha[j * p.w + k] * 255)));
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
