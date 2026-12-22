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
 *      and zooms in, frame by frame, just enough that no border shows (optzoom=2).
 *      optzoom=1 (one zoom for the whole clip) is worked out from the path before
 *      it is inverted: the turned frame showed black wedges in its corners (49ers
 *      Purdy shot 3, tests 7 and 8 on 2026-12-19); even 6% more zoom left one.
 *      The path is capped (maxshift 4% of the width, maxangle 0.04 rad): a reference
 *      shot with a big swing (49ers YT clone shot 4, 2026-12-19, "the view swings
 *      around") made optzoom=2 zoom in until only the jersey hem filled the frame.
 *      A hand-held camera is the small sway; the big move is in our clip already.
 * Any black corner the clip itself does not have still sends back the clip
 * without the camera (darkCorners): a still camera beats a broken frame.
 * Versioned in the storage key: a change here is a new file, not a stale one.
 */
const SHAKE_VERSION = 'v3';
/** The most of the reference's camera path put on our clip: a share of the width, and radians. */
const MAX_SHIFT = 0.04;
const MAX_ANGLE = 0.04;
const FPS = 30;

async function sizeOf(file: string): Promise<[number, number]> {
  const info = await ffmpeg(['-i', file, '-f', 'null', '-t', '0.01', '-']).catch((e: { stderr?: string }) => e.stderr ?? '');
  const m = String(info).match(/, (\d{2,5})x(\d{2,5})[, ]/);
  return m ? [Number(m[1]), Number(m[2])] : [720, 1280];
}

/** The darkest each corner gets over the clip (mean luma of a small patch, 0–255). */
async function cornerLows(file: string): Promise<number[]> {
  const lows: number[] = [];
  for (const [x, y] of [['0', '0'], ['iw*31/32', '0'], ['0', 'ih*47/48'], ['iw*31/32', 'ih*47/48']]) {
    const out = await ffmpeg(['-i', file, '-an', '-vf', `crop=iw/32:ih/48:${x}:${y},signalstats,metadata=print:key=lavfi.signalstats.YAVG`, '-f', 'null', '-']).catch((e: { stderr?: string }) => e.stderr ?? '');
    const values = [...String(out).matchAll(/YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    lows.push(values.length ? Math.min(...values) : 255);
  }
  return lows;
}

/** A corner gone black that is not black in the clip itself: the turned frame showed its edge. */
export async function darkCorners(out: string, source: string): Promise<boolean> {
  const [after, before] = await Promise.all([cornerLows(out), cornerLows(source)]);
  return after.some((v, k) => v < 20 && before[k] - v > 25);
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
      ['-i', clip, '-an', '-vf', `fps=${FPS},vidstabtransform=input=ref.trf:invert=1:smoothing=0:optzoom=2:maxshift=${Math.round(w * MAX_SHIFT)}:maxangle=${MAX_ANGLE}:interpol=bicubic:crop=black,unsharp=5:5:0.4:3:3:0.2`,
        '-frames:v', String(Math.round(args.seconds * FPS)), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'veryfast', 'out.mp4'],
      { cwd: dir, timeoutMs: 5 * 60_000 },
    );
    if (await darkCorners(path.join(dir, 'out.mp4'), clip)) {
      console.warn(`[camera-shake] ${args.clipUrl}: a black corner showed — kept without the reference camera`);
      return args.clipUrl;
    }
    const key = `camera-shake:${SHAKE_VERSION}|${args.clipUrl}|${args.referenceFile}|${args.referenceStartS.toFixed(3)}|${args.seconds.toFixed(3)}`;
    return (await save({ data: await readFile(path.join(dir, 'out.mp4')), ext: 'mp4', key })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
