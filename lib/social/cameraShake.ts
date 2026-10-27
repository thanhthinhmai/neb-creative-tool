import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath, save } from '../storage';

/**
 * The reference's hand-held camera, put on our clip.
 *
 * A selfie or a phone held in the hand sways and drifts the whole time; our
 * clip is asked for a still camera (Veo adds hands when told "hand-held", and
 * drifts on its own when told nothing). On the Dodgers clone the mirror-selfie
 * shots came out at 0.34–0.42 of the reference's motion largely for that: the
 * person moved, the frame did not.
 *
 * Free and local, two ffmpeg passes:
 *   1. vidstabdetect measures the reference stretch's camera path, frame by
 *      frame (at our clip's size and frame rate, so the shifts are in our pixels);
 *   2. vidstabtransform with invert=1 applies that path to our clip instead of
 *      removing it — smoothing=0 keeps the whole path, slow drift and shake —
 *      and zooms in just enough (optzoom) that no border shows.
 * Versioned in the storage key: a change here is a new file, not a stale one.
 */
const SHAKE_VERSION = 'v1';
const FPS = 30;

async function sizeOf(file: string): Promise<[number, number]> {
  const info = await ffmpeg(['-i', file, '-f', 'null', '-t', '0.01', '-']).catch((e: { stderr?: string }) => e.stderr ?? '');
  const m = String(info).match(/, (\d{2,5})x(\d{2,5})[, ]/);
  return m ? [Number(m[1]), Number(m[2])] : [720, 1280];
}

export async function addReferenceCamera(args: { clipUrl: string; referenceFile: string; referenceStartS: number; seconds: number }): Promise<string> {
  const clip = localPath(args.clipUrl);
  if (!clip) return args.clipUrl;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'camera-shake-'));
  try {
    const [w, h] = await sizeOf(clip);
    // The reference stretch at our size and frame rate (cropped to fill, as our frame copies it).
    await ffmpeg(
      ['-ss', args.referenceStartS.toFixed(3), '-t', args.seconds.toFixed(3), '-i', args.referenceFile, '-an', '-vf',
        `fps=${FPS},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},vidstabdetect=result=ref.trf:shakiness=8:accuracy=15:stepsize=6:mincontrast=0.2`,
        '-f', 'null', '-'],
      { cwd: dir, timeoutMs: 5 * 60_000 },
    );
    await ffmpeg(
      ['-i', clip, '-an', '-vf', `fps=${FPS},vidstabtransform=input=ref.trf:invert=1:smoothing=0:optzoom=1:interpol=bicubic:crop=black,unsharp=5:5:0.4:3:3:0.2`,
        '-frames:v', String(Math.round(args.seconds * FPS)), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'veryfast', 'out.mp4'],
      { cwd: dir, timeoutMs: 5 * 60_000 },
    );
    const key = `camera-shake:${SHAKE_VERSION}|${args.clipUrl}|${args.referenceFile}|${args.referenceStartS.toFixed(3)}|${args.seconds.toFixed(3)}`;
    return (await save({ data: await readFile(path.join(dir, 'out.mp4')), ext: 'mp4', key })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
