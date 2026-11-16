import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';

/**
 * How different two pictures are, as the mean absolute difference of their
 * grey values (0–255) on a small grid — 0 for the same picture. The image
 * model sometimes hands the reference frame back untouched when asked to
 * redraw it with our product (the reference's red vest, its caption burned
 * in): measured on the arena runs, an unchanged copy read 1.6–4.0, every real
 * redraw of the same composition 29.8 or more (2026-11-14, 70 takes).
 */
const W = 24;
const H = 42;

async function grey(file: string, dir: string, name: string): Promise<Buffer> {
  const out = path.join(dir, `${name}.gray`);
  await ffmpeg(['-i', file, '-vf', `scale=${W}:${H}:flags=area,format=gray`, '-frames:v', '1', '-f', 'rawvideo', out]);
  return readFile(out);
}

export async function imageDifference(aUrl: string, bUrl: string): Promise<number | null> {
  const a = localPath(aUrl);
  const b = localPath(bUrl);
  if (!a || !b) return null;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'same-'));
  try {
    const [x, y] = await Promise.all([grey(a, dir, 'a'), grey(b, dir, 'b')]);
    if (x.length !== y.length || !x.length) return null;
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
    return sum / x.length;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Below this the redraw is the reference frame handed back. */
export const UNCHANGED_BELOW = Number(process.env.SAME_IMAGE_BELOW ?? 10);
