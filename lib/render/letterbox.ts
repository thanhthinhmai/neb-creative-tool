import { save, localPath } from '../storage';
import { run as ffmpeg, FfmpegError } from './ffmpeg';

/**
 * Remove black bars an image model baked into a frame.
 *
 * Given reference images of another shape — a square pack shot, a landscape
 * photo of a sachet — the image model draws at THAT shape and pads the result
 * out to the requested 9:16 with solid black. The frame is the right size and
 * wrong in the way that matters: every clip animated from it, and the export,
 * carry a black band top and bottom. In one run it was exactly the five shots
 * that had the product attached.
 *
 * So each generated frame is checked, and a letterboxed one is cropped to its
 * picture and scaled back up to fill the frame (cropping the sides a little,
 * which keeps a centred subject). A frame without bars is returned unchanged,
 * and nothing here calls a vendor.
 */

/** Bars thinner than this share of the frame are left alone — JPEG noise, a dark edge. */
const MIN_BAR = 0.03;

async function detect(file: string): Promise<{ w: number; h: number; x: number; y: number } | null> {
  // cropdetect needs frames to look at, so the still is looped briefly.
  const stderr = await ffmpeg([
    '-loop', '1', '-i', file, '-t', '0.2',
    // limit 8: only near-pure black. At 24 a dark charcoal wall read as a bar,
    // and a black jersey on a dark set (49ers, shot 4) was cropped to 59% of its
    // height and blown up — every redraw and zoom-out came back a close-up.
    '-vf', 'cropdetect=limit=8:round=2:reset=0',
    '-f', 'null', '-',
  ]).catch((e: FfmpegError) => e.stderr ?? '');
  const all = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  const m = all[all.length - 1];
  return m ? { w: +m[1], h: +m[2], x: +m[3], y: +m[4] } : null;
}

async function size(file: string): Promise<{ w: number; h: number } | null> {
  const stderr = await ffmpeg(['-i', file]).catch((e: FfmpegError) => e.stderr ?? '');
  const m = /Video: .*?, (\d{2,5})x(\d{2,5})/.exec(stderr);
  return m ? { w: +m[1], h: +m[2] } : null;
}

/** The URL of a bar-free version of this frame (the same URL when it had none). */
export async function removeLetterbox(url: string): Promise<string> {
  const file = localPath(url);
  if (!file) return url;
  const [dim, box] = await Promise.all([size(file), detect(file)]);
  if (!dim || !box) return url;

  const barredV = dim.h - box.h > dim.h * MIN_BAR;
  const barredH = dim.w - box.w > dim.w * MIN_BAR;
  // Padding is centred: bars of very different sizes are a dark part of the
  // picture, not a letterbox.
  const even = (lead: number, trail: number, full: number) => Math.abs(lead - trail) <= full * 0.04;
  const centred =
    (!barredV || even(box.y, dim.h - box.y - box.h, dim.h)) && (!barredH || even(box.x, dim.w - box.x - box.w, dim.w));
  // A near-black picture detects as one tiny box; that is not a letterbox.
  const plausible = box.w > dim.w * 0.4 && box.h > dim.h * 0.4;
  if (!(barredV || barredH) || !plausible || !centred) return url;

  const out = `${file}.unboxed.jpg`;
  await ffmpeg([
    '-i', file,
    '-vf',
    `crop=${box.w}:${box.h}:${box.x}:${box.y},` +
      `scale=${dim.w}:${dim.h}:force_original_aspect_ratio=increase,crop=${dim.w}:${dim.h}`,
    '-q:v', '2',
    out,
  ]);
  const { readFile, unlink } = await import('node:fs/promises');
  try {
    const saved = await save({ data: await readFile(out), ext: 'jpg', key: `unboxed|${url}` });
    return saved.url;
  } finally {
    await unlink(out).catch(() => {});
  }
}
