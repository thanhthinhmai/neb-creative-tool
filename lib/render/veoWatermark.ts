import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FfmpegError, run } from './ffmpeg';

/**
 * The small "Veo" mark Flow burns into the bottom-right corner of its clips,
 * painted over with ffmpeg's delogo (fills from the edges of the box): instant,
 * no model. Measured on 720×1280 Flow downloads at x 683–704, y 1254–1264; the
 * box below is that with a margin, as fractions so other sizes scale with it.
 * A clip without the mark (a plan that leaves it off) only gets a few blurred
 * pixels in that corner. FLOW_KEEP_WATERMARK=1 turns it off.
 */
const BOX = { x: 0.94, y: 0.9758, w: 0.0458, h: 0.0164 };

/** Width × height of the first video stream, from ffmpeg's own banner (no ffprobe is shipped). */
async function frameSize(file: string): Promise<{ w: number; h: number } | null> {
  const banner = await run(['-i', file]).catch((e: FfmpegError) => e.stderr ?? '');
  const m = banner.match(/Video:.*?, (\d{2,5})x(\d{2,5})/);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

/** The clip with the Veo mark painted over; the original bytes when that cannot be done. */
export async function removeVeoWatermark(data: Buffer, ext: string): Promise<Buffer> {
  if (/^(1|true|yes)$/i.test(process.env.FLOW_KEEP_WATERMARK ?? '')) return data;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'veo-wm-'));
  try {
    const src = path.join(dir, `in.${ext || 'mp4'}`);
    const out = path.join(dir, 'out.mp4');
    await writeFile(src, data);
    const size = await frameSize(src);
    if (!size) throw new Error('could not read the frame size');
    const x = Math.round(size.w * BOX.x);
    const y = Math.round(size.h * BOX.y);
    // delogo needs the box inside the frame with a pixel to spare on every side.
    const w = Math.min(Math.round(size.w * BOX.w), size.w - x - 2);
    const h = Math.min(Math.round(size.h * BOX.h), size.h - y - 2);
    await run(['-i', src, '-map', '0:v:0', '-map', '0:a?', '-vf', `delogo=x=${x}:y=${y}:w=${w}:h=${h}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out]);
    return await readFile(out);
  } catch (err) {
    console.warn(`[flow] Veo watermark not removed, keeping the clip as it came: ${err instanceof Error ? err.message.slice(0, 200) : err}`);
    return data;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
