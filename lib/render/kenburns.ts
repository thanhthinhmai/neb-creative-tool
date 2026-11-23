import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { run, frameSize, FFMPEG } from './ffmpeg';

const exec = promisify(execFile);

/**
 * The photo's background colour, when it has one.
 *
 * Product photography is almost always shot on a plain sweep, and a pack shot
 * fitted into a 9:16 frame leaves a band above and below it. Filling that band
 * with the sweep's own colour makes the join invisible. Filling it with a
 * blurred copy — the general-purpose answer — leaves a hard rectangle edge
 * around the product, which reads as a photo pasted onto a backdrop.
 *
 * Three answers:
 *   sweep     all four corners agree: one flat colour, pad with it.
 *   gradient  left and right agree along the top and along the bottom, but top
 *             and bottom differ — a vertical studio gradient (yellow fading to
 *             green, say). No single colour matches it, and the blurred fill
 *             put the pack in a visible square; extending the photo's own edge
 *             pixels outward continues the gradient seamlessly.
 *   null      anything else (a lifestyle shot, a busy background): blurred fill.
 */
type Backdrop = { kind: 'sweep'; colour: string } | { kind: 'gradient' } | null;

async function backdrop(imagePath: string): Promise<Backdrop> {
  const { stdout } = await exec(
    FFMPEG,
    // A 16x16 grid, so each corner cell averages only ~6% of the width. Sampled
    // at 3x3 the "corners" were averages of whole thirds of the picture, which
    // include the product itself — they never matched, and every photo fell
    // through to the blurred fill.
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', imagePath, '-vf', 'scale=16:16',
     '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    // maxBuffer covers stderr too, and ffmpeg is chatty there even at -loglevel
    // error. Sizing it to the 27 bytes of pixels wanted here fails the whole
    // call on a warning.
    { encoding: 'buffer', maxBuffer: 1024 * 1024 },
  );
  if (stdout.length < 16 * 16 * 3) return null;

  // Corner cells of the 16x16 grid.
  const at = (i: number) => [stdout[i * 3], stdout[i * 3 + 1], stdout[i * 3 + 2]] as const;
  const same = (a: readonly number[], b: readonly number[]) =>
    Math.abs(a[0] - b[0]) < 12 && Math.abs(a[1] - b[1]) < 12 && Math.abs(a[2] - b[2]) < 12;
  const [tl, tr, bl, br] = [at(0), at(15), at(240), at(255)];

  if (same(tl, tr) && same(tl, bl) && same(tl, br)) {
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    return { kind: 'sweep', colour: `0x${hex(tl[0])}${hex(tl[1])}${hex(tl[2])}` };
  }
  if (same(tl, tr) && same(bl, br)) return { kind: 'gradient' };
  return null;
}

/** Pixel size of an image, read from ffmpeg's own description of the input. */
async function imageSize(imagePath: string): Promise<{ w: number; h: number } | null> {
  // No output file, so ffmpeg exits non-zero — the stream line is still printed.
  const stderr = await exec(FFMPEG, ['-hide_banner', '-nostdin', '-i', imagePath], {
    maxBuffer: 1024 * 1024,
  }).then(
    (r) => String(r.stderr),
    (e: { stderr?: string }) => String(e.stderr ?? ''),
  );
  const m = /Video: .*?, (\d{2,5})x(\d{2,5})/.exec(stderr);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/**
 * A clip built from a real photograph, by moving a camera across it.
 *
 * This exists for one reason: image models cannot write text. Ask any of them
 * for a bottle with a label and the label comes back as convincing-looking
 * gibberish — which is fine for a background prop and fatal for the shot whose
 * whole job is to show the customer what to look for on the shelf.
 *
 * So the product hero shot is not generated at all. The photograph the brand
 * uploaded is the shot, and a slow push gives it the motion the timeline
 * expects. The packaging is then exactly right because nothing redrew it, and
 * the clip costs nothing because no vendor was involved.
 *
 * Distinct from placeholder.ts's makeClip, which exists to give mock runs
 * something to play: that one optimises for speed (ultrafast, tiny scale-up)
 * because its output is thrown away. This output ships.
 */

export type PhotoMove = 'push-in' | 'pull-out' | 'pan-left' | 'pan-right' | 'pan-up' | 'pan-down';

/** Bump when the output changes, so cached clips are rebuilt. v2: gradient backdrops. v3: trim sweep margins. */
export const KENBURNS_VERSION = 'v3';

/**
 * The product's bounding box on a plain sweep: every pixel that differs from
 * the sweep colour, found on a small copy and scaled back up, with a margin so
 * the crop never touches the edge of the pack. Null when the product already
 * fills most of the photo (nothing worth trimming) or cannot be found.
 */
async function productBox(
  imagePath: string,
  colourHex: string,
): Promise<{ w: number; h: number; x: number; y: number } | null> {
  const size = await imageSize(imagePath);
  if (!size) return null;
  const sw = 200;
  const sh = Math.max(2, Math.round((size.h / size.w) * sw));
  const { stdout } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', imagePath, '-vf', `scale=${sw}:${sh}`,
     '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
    { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 },
  );
  const bg = [1, 3, 5].map((i) => parseInt(colourHex.slice(2 + i - 1, 2 + i + 1), 16));
  let x0 = sw, y0 = sh, x1 = -1, y1 = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 3;
      const d = Math.abs(stdout[i] - bg[0]) + Math.abs(stdout[i + 1] - bg[1]) + Math.abs(stdout[i + 2] - bg[2]);
      if (d > 60) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const k = size.w / sw;
  const margin = 0.04;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw * bh > sw * sh * 0.8) return null; // already fills the photo
  const x = Math.max(0, Math.floor((x0 - bw * margin) * k));
  const y = Math.max(0, Math.floor((y0 - bh * margin) * k));
  const w = Math.min(size.w - x, Math.ceil(bw * (1 + 2 * margin) * k));
  const h = Math.min(size.h - y, Math.ceil(bh * (1 + 2 * margin) * k));
  return { w: w - (w % 2), h: h - (h % 2), x, y };
}

function tmp(suffix: string): string {
  return path.join(os.tmpdir(), `kenburns-${process.pid}-${randomUUID()}-${suffix}`);
}

export async function makeKenBurnsClip(args: {
  /** Absolute path of the source photograph. */
  imagePath: string;
  seconds: number;
  aspectRatio: string;
  /** How far the push travels. 1.08 is a drift; past ~1.2 it reads as a zoom. */
  zoomTo?: number;
  /**
   * fit    (default) a product photo: kept whole inside the frame, the gap filled.
   * cover  a frame already composed for this aspect ratio (a generated starter
   *        frame): fills the frame edge to edge, nothing padded.
   */
  mode?: 'fit' | 'cover';
  /**
   * The camera move. push-in (default) creeps towards the centre; pull-out
   * starts close and opens up; the pans hold a slight zoom and travel across.
   */
  move?: PhotoMove;
}): Promise<Buffer> {
  const { w, h } = frameSize(args.aspectRatio);
  const fps = 30;
  const frames = Math.max(1, Math.round(args.seconds * fps));
  const zoomTo = args.zoomTo ?? 1.08;
  const out = tmp('clip.mp4');

  // zoompan samples its input per output frame, so a source at final size makes
  // the push crawl pixel by pixel and visibly judder. Working four times up and
  // scaling back down gives it room to interpolate smoothly.
  const superW = w * 4;
  const superH = h * 4;
  const step = (zoomTo - 1) / frames;

  // The product must stay WHOLE. Filling a 9:16 frame from a square pack shot
  // by cropping cuts the cap off the top and the base off the bottom — which is
  // the one thing this shot exists to show. So the photo is fitted inside the
  // frame at FIT_SCALE, and the gap is filled with a blurred, darkened copy of
  // itself: the frame is full, the packaging is untouched.
  const FIT_SCALE = 0.86;
  const fitW = Math.round(superW * FIT_SCALE);
  const fitH = Math.round(superH * FIT_SCALE);

  // zoompan expressions per move. `on` is the output frame number; a pan
  // holds a constant zoom so there is room to travel, and covers it at an even
  // speed across the clip.
  const n = Math.max(1, frames - 1);
  const panZoom = Math.max(zoomTo, 1.12).toFixed(3);
  const centreX = 'iw/2-(iw/zoom/2)';
  const centreY = 'ih/2-(ih/zoom/2)';
  const motion: Record<PhotoMove, { z: string; x: string; y: string }> = {
    'push-in': { z: `min(zoom+${step.toFixed(6)},${zoomTo})`, x: centreX, y: centreY },
    'pull-out': { z: `max(${zoomTo}-on*${step.toFixed(6)},1)`, x: centreX, y: centreY },
    'pan-right': { z: panZoom, x: `(iw-iw/zoom)*on/${n}`, y: centreY },
    'pan-left': { z: panZoom, x: `(iw-iw/zoom)*(1-on/${n})`, y: centreY },
    'pan-down': { z: panZoom, x: centreX, y: `(ih-ih/zoom)*on/${n}` },
    'pan-up': { z: panZoom, x: centreX, y: `(ih-ih/zoom)*(1-on/${n})` },
  };
  const m = motion[args.move ?? 'push-in'];
  const push =
    `zoompan=z='${m.z}'` +
    `:x='${m.x}':y='${m.y}'` +
    `:d=${frames}:s=${w}x${h}:fps=${fps},format=yuv420p[v]`;

  const bd = args.mode === 'cover' ? null : await backdrop(args.imagePath);
  const size = bd?.kind === 'gradient' ? await imageSize(args.imagePath) : null;

  // On a plain sweep, crop to the product first. A cut-out pack shot usually
  // arrives with wide empty margins; fitted as-is, the pouch sat small in the
  // middle of a white frame — the one shot whose job is to show the product.
  const box = bd?.kind === 'sweep' ? await productBox(args.imagePath, bd.colour) : null;
  const trim = box ? `crop=${box.w}:${box.h}:${box.x}:${box.y},` : '';

  let filter: string;
  if (args.mode === 'cover') {
    filter =
      `[0:v]scale=${superW}:${superH}:force_original_aspect_ratio=increase,` +
      `crop=${superW}:${superH},${push}`;
  } else if (bd?.kind === 'sweep') {
    // Shot on a plain sweep: extend that same colour and the join disappears.
    filter =
      `[0:v]${trim}scale=${fitW}:${fitH}:force_original_aspect_ratio=decrease,` +
      `pad=${superW}:${superH}:(ow-iw)/2:(oh-ih)/2:color=${bd.colour},${push}`;
  } else if (bd?.kind === 'gradient' && size) {
    // A gradient backdrop: pad, then smear the photo's outermost rows and
    // columns across the padding. fillborders takes exact pixel counts, so the
    // fitted size is computed here rather than left to scale's expressions.
    const k = Math.min(fitW / size.w, fitH / size.h);
    const w1 = Math.round((size.w * k) / 2) * 2;
    const h1 = Math.round((size.h * k) / 2) * 2;
    const x0 = Math.round((superW - w1) / 4) * 2;
    const y0 = Math.round((superH - h1) / 4) * 2;
    filter =
      `[0:v]scale=${w1}:${h1},` +
      `pad=${superW}:${superH}:${x0}:${y0}:color=black,` +
      `fillborders=left=${x0}:right=${superW - w1 - x0}:top=${y0}:bottom=${superH - h1 - y0}:mode=smear,` +
      push;
  } else {
    filter = // Anything else: a blurred, darkened copy of the photo behind it.
      `[0:v]split=2[bg][fg];` +
      `[bg]scale=${superW}:${superH}:force_original_aspect_ratio=increase,` +
      `crop=${superW}:${superH},gblur=sigma=${Math.round(superW / 40)},eq=brightness=-0.08[bgb];` +
      `[fg]scale=${fitW}:${fitH}:force_original_aspect_ratio=decrease[fgs];` +
      `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,${push}`;
  }

  try {
    await run([
      '-loop',
      '1',
      '-i',
      args.imagePath,
      '-t',
      String(args.seconds),
      '-filter_complex',
      filter,
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-r',
      String(fps),
      '-movflags',
      '+faststart',
      out,
    ]);
    return await readFile(out);
  } finally {
    await unlink(out).catch(() => {});
  }
}

/**
 * A still shot copied from the reference's own move (lib/social/stillShot.ts):
 * a frame composed for this aspect ratio, zoomed and panned at the rates
 * measured on the reference — zoom per second compounding, pan as a share of
 * the visible picture per second. Panning needs room past the edges, so the
 * picture starts just far enough in to travel the whole pan without showing
 * an edge. A hold (all zero) is the frame as it is.
 */
export async function makeMeasuredStillClip(args: {
  imagePath: string;
  seconds: number;
  aspectRatio: string;
  zoomPerS: number;
  panXPerS: number;
  panYPerS: number;
}): Promise<Buffer> {
  const { w, h } = frameSize(args.aspectRatio);
  const fps = 30;
  const frames = Math.max(1, Math.round(args.seconds * fps));
  const superW = w * 4;
  const superH = h * 4;
  const T = args.seconds;
  // Room for the pan, in units of the visible picture: zoom z leaves (z − 1) of it to travel.
  const travel = Math.max(Math.abs(args.panXPerS), Math.abs(args.panYPerS)) * T;
  const base = 1 + travel * 1.05 + (travel > 0 ? 0.01 : 0);
  const g = Math.log(1 + args.zoomPerS);
  // Pulling out starts close and ends at `base`; pushing in starts at `base`.
  const zoom = g >= 0 ? `${base.toFixed(5)}*exp(${g.toFixed(6)}*on/${fps})` : `${base.toFixed(5)}*exp(${g.toFixed(6)}*(on/${fps}-${T.toFixed(3)}))`;
  // The picture travels right by panXPerS of the visible width a second: the window moves left.
  const span = (p: number, dim: 'iw' | 'ih') => `${dim}/2-(${dim}/zoom/2)-(${p.toFixed(5)})*(on/${fps}-${(T / 2).toFixed(3)})*${dim}/zoom`;
  const x = `max(0,min(iw-iw/zoom,${span(args.panXPerS, 'iw')}))`;
  const y = `max(0,min(ih-ih/zoom,${span(args.panYPerS, 'ih')}))`;
  const filter =
    `[0:v]scale=${superW}:${superH}:force_original_aspect_ratio=increase,crop=${superW}:${superH},` +
    `zoompan=z='${zoom}':x='${x}':y='${y}':d=${frames}:s=${w}x${h}:fps=${fps},format=yuv420p[v]`;
  const out = tmp('still.mp4');
  try {
    await run(['-loop', '1', '-i', args.imagePath, '-t', String(T), '-filter_complex', filter, '-map', '[v]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(fps), '-movflags', '+faststart', out]);
    return await readFile(out);
  } finally {
    await unlink(out).catch(() => {});
  }
}

/** Convenience for callers holding bytes rather than a path. */
export async function makeKenBurnsClipFromBuffer(args: {
  image: Buffer;
  seconds: number;
  aspectRatio: string;
  zoomTo?: number;
}): Promise<Buffer> {
  const src = tmp('src');
  await writeFile(src, args.image);
  try {
    return await makeKenBurnsClip({ ...args, imagePath: src });
  } finally {
    await unlink(src).catch(() => {});
  }
}
