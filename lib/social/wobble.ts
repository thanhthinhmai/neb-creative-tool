import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg } from '../render/ffmpeg';

/**
 * How much the picture trembles, measured — no AI.
 *
 * The picture's path is read frame by frame (vidstabdetect), and what is left of it
 * around its own smooth line (an 11-frame moving average) is the tremble, in pixels at
 * 1080 wide. A steady push or pan leaves almost nothing however fast it is; a clip that
 * goes back and forth shows. Steady reference shots measure 0.2–0.9; the shots the user
 * called shaky 2.5–6 (Longhorns, Rays and Vice City clones, 2026-12-24). Big hand actions
 * count too, so it is compared with the reference's own number, never read alone.
 *
 * Null when the stretch is too short to tell (under ~0.7 s).
 */
export async function wobbleOf(file: string, startS: number, seconds: number): Promise<number | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wobble-'));
  try {
    await ffmpeg(
      ['-ss', Math.max(0, startS).toFixed(3), '-t', seconds.toFixed(3), '-i', file, '-an', '-vf',
        'scale=1080:1920,fps=30,vidstabdetect=result=w.trf:shakiness=6:accuracy=12:stepsize=4:mincontrast=0.2:fileformat=ascii',
        '-f', 'null', '-'],
      { cwd: dir, timeoutMs: 5 * 60_000 },
    );
    return wobbleFromTrf(await readFile(path.join(dir, 'w.trf'), 'utf8'));
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const mean = (a: number[]) => a.reduce((n, v) => n + v, 0) / (a.length || 1);
const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);

/** The tremble of a vidstabdetect (ascii) result; exported for the check. */
export function wobbleFromTrf(text: string): number | null {
  const steps: [number, number][] = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('Frame')) continue;
    const v = [...line.matchAll(/\(LM (-?\d+) (-?\d+) /g)].map((m) => [Number(m[1]), Number(m[2])]);
    const mx = median(v.map((a) => a[0]));
    const my = median(v.map((a) => a[1]));
    // The picture's own move: the patches that agree with the middle one.
    const same = v.filter((a) => Math.hypot(a[0] - mx, a[1] - my) <= 6);
    steps.push([mean(same.map((a) => a[0])), mean(same.map((a) => a[1]))]);
  }
  let x = 0;
  let y = 0;
  // The edges are left out: the cut itself and the first frames settling.
  const p = steps.slice(4, -5).map(([dx, dy]) => [(x += dx), (y += dy)]);
  const off = p.slice(5, -5).map((a, i) => {
    const around = p.slice(i, i + 11);
    return (a[0] - mean(around.map((b) => b[0]))) ** 2 + (a[1] - mean(around.map((b) => b[1]))) ** 2;
  });
  return off.length ? Math.round(Math.sqrt(mean(off)) * 100) / 100 : null;
}

/** Trembles clearly more than it may: twice the reference's own, and enough to be seen. */
export const WOBBLE_LIMITS = { ratio: 2, floor: 1.2 } as const;

export function shakier(ours: number | null | undefined, allowed: number | null | undefined): boolean {
  return ours != null && allowed != null && ours > WOBBLE_LIMITS.floor && ours > allowed * WOBBLE_LIMITS.ratio;
}
