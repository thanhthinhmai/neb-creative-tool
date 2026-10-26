import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg, probeDuration } from './ffmpeg';
import { localPath, save } from '../storage';

/**
 * The last frame a viewer sees of a clip that plays for `seconds`: the export
 * trims each clip to its segment (render.ts), so that is the frame at
 * min(seconds, clip length), not the clip's own last frame.
 *
 * Used as the next shot's starter frame, it makes the cut a continuation: the
 * same set, product and light carry over, where two frames drawn on their own
 * drift apart. Local ffmpeg — free.
 */
const CHAIN_VERSION = 'v1';

export async function lastShownFrame(videoUrl: string, seconds: number): Promise<string> {
  const file = localPath(videoUrl);
  if (!file) throw new Error('The previous clip is not stored locally.');
  const length = await probeDuration(file);
  const shown = seconds > 0 && length > 0 ? Math.min(seconds, length) : length || seconds;
  // One frame before the end: seeking exactly to the end returns nothing.
  const at = Math.max(0, shown - 1 / 30);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chain-'));
  try {
    const out = path.join(dir, 'last.jpg');
    await ffmpeg(['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-q:v', '2', out]);
    return (await save({ data: await readFile(out), ext: 'jpg', key: `chain:${CHAIN_VERSION}|${videoUrl}|${at.toFixed(3)}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
