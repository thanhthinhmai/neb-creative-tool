import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';

const exec = promisify(execFile);
const W = 180;
const H = 320;
const FPS = 30;
/** How far a still may be moved into its shot: a zoom blur at a cut lasts 1–4 frames. */
const REACH_S = 0.2;
/** Blurred = less than this share of the detail of the clearest frame within reach; clear = at least CLEAR of it. */
const BLURRED = 0.4;
const CLEAR = 0.75;

/** The detail in a grey picture: the mean absolute second difference. */
function detail(px: Buffer, at: number): number {
  let sum = 0;
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = at + y * W + x;
      sum += Math.abs(4 * px[i] - px[i - 1] - px[i + 1] - px[i - W] - px[i + W]);
    }
  return sum / ((W - 2) * (H - 2));
}

/**
 * The still at `at`, moved into the shot when it sits in a transition's blur. A one-frame zoom
 * blur at a hard cut is not recognised as a transition (transitions.ts), and the frame drawn from
 * it was the previous shot's number in streaks (Rays shot 3, 2026-12-25). `into`: +1 for a
 * shot's first still, −1 for its last. A shot that is soft throughout is left alone.
 */
export async function sharpStillAt(file: string, at: number, into: 1 | -1, shot: { startS: number; endS: number }): Promise<number> {
  const reach = Math.min(REACH_S, (shot.endS - shot.startS) * 0.25);
  const from = Math.max(0, into > 0 ? at : at - reach);
  const { stdout } = await exec(
    FFMPEG,
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', from.toFixed(3), '-t', (reach + 0.5 / FPS).toFixed(3), '-i', file, '-vf', `fps=${FPS},scale=${W}:${H}:flags=area,format=gray`, '-an', '-f', 'rawvideo', '-'],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
  );
  const values = Array.from({ length: Math.floor(stdout.length / (W * H)) }, (_, k) => detail(stdout, k * W * H));
  if (values.length < 3) return at;
  const order = into > 0 ? values : [...values].reverse();
  const best = Math.max(...order);
  if (order[0] >= best * BLURRED) return at;
  const k = order.findIndex((v) => v >= best * CLEAR);
  return at + (into * k) / FPS;
}
