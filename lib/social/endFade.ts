import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';

const exec = promisify(execFile);
const FPS = 30;
const SIDE = 16;

/**
 * How long the video fades to black at its very end, or null when it does not. No AI.
 * The analysis named the fade in words but no field of the plan carried it, so the clone
 * ended on a hard stop unless somebody added it by hand (Longhorns clone, 2026-12-24).
 */
export async function endFadeOf(file: string, durationS: number): Promise<number | null> {
  const from = Math.max(0, durationS - 2.5);
  const { stdout } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', from.toFixed(3), '-i', file, '-vf', `fps=${FPS},scale=${SIDE}:${SIDE}:flags=area,format=gray`, '-an', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
  );
  const n = SIDE * SIDE;
  const light: number[] = [];
  for (let i = 0; i + n <= stdout.length; i += n) light.push(stdout.subarray(i, i + n).reduce((a, b) => a + b, 0) / n);
  return fadeOfLight(light);
}

/** The same from the frames' mean brightness (0–255), FPS a second. */
export function fadeOfLight(light: number[]): number | null {
  if (light.length < 10) return null;
  const usual = [...light.slice(0, Math.ceil(light.length / 2))].sort((a, b) => a - b)[Math.floor(light.length / 4)];
  // Nearly black at the end; a last frame is seldom at zero yet.
  if (usual < 20 || light[light.length - 1] > Math.min(10, usual * 0.2)) return null;
  // The fade starts after the last frame that is still as bright as usual.
  let start = light.length - 1;
  while (start > 0 && light[start] < usual * 0.96) start--;
  const slope = light.slice(start);
  // A fade passes through the greys, always darker; a cut to black jumps.
  const greys = slope.filter((v) => v > usual * 0.2 && v < usual * 0.9).length;
  const falling = slope.every((v, k) => k === 0 || v <= slope[k - 1] + 1);
  const seconds = (slope.length - 1) / FPS;
  if (greys < 3 || !falling || seconds > 1.5) return null;
  return +seconds.toFixed(2);
}
