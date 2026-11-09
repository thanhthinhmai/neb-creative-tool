import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg } from '../render/ffmpeg';
import { planPatches } from '../render/inpaint';
import { localPath, loadCached, save } from '../storage';
import { shotSeconds } from './build';
import type { EditState } from './types';

/**
 * Erase areas on the Edit video page: stills of the source to draw them on
 * (the page) or to measure and check them (the agent), and how long erasing
 * will take. The erasing itself is lib/render/inpaint.ts, run by cutShot.
 */

/** Seconds per frame the model takes on a desktop CPU (measured: 1.9–2.3 s, 1080×1920, one area). */
export const ERASE_S_PER_FRAME = 2.3;

/**
 * About how long erasing every shot will take, in seconds, at most (less when
 * the picture around the area stands still). The model runs once per crop per
 * frame, and areas close together share a crop: `crops` defaults to how many
 * the edit's areas make; pass 1 for the time per area.
 */
export function eraseEstimate(state: EditState, crops = planPatches(state.erase ?? [], state.width, state.height).length): number {
  if (!crops) return 0;
  const frames = state.shots.reduce((n, s) => n + shotSeconds(s) * 30, 0);
  return Math.round(frames * ERASE_S_PER_FRAME * crops);
}

export const minutes = (s: number) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`);

/** A still of the source picture at `t` seconds, `width` wide. Cached. */
export async function sourceStill(state: EditState, t: number, width = 720): Promise<string> {
  const at = Math.min(Math.max(0, t), Math.max(0, state.durationS - 0.05));
  const key = `edit-source-still|${state.sourceUrl}|${at.toFixed(2)}|${width}`;
  const cached = await loadCached<{ v: string }>(key, 'jpg');
  if (cached) return cached.url;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-sstill-'));
  try {
    const out = path.join(dir, 's.jpg');
    await ffmpeg(['-ss', at.toFixed(3), '-i', localPath(state.sourceUrl)!, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', out]);
    return (await save({ data: await readFile(out), ext: 'jpg', key, meta: { v: 'still' } })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The source at `t` with grid lines every 10 % (yellow at 50 %) and the areas
 * drawn as red boxes: what the agent measures on and checks against. JPEG, base64.
 */
export async function markedStill(state: EditState, t: number, areas: { x: number; y: number; w: number; h: number }[]): Promise<string> {
  const still = await sourceStill(state, t, 720);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edit-mark-'));
  try {
    const out = path.join(dir, 'm.jpg');
    const grid = [
      // lines every 10 % (dark under light, readable on any picture), yellow at 50 %
      'drawgrid=w=iw/10:h=ih/10:t=3:c=black@0.45',
      'drawgrid=w=iw/10:h=ih/10:t=1:c=white@0.85',
      'drawbox=x=iw/2-1:y=0:w=2:h=ih:c=yellow@0.7:t=fill',
      'drawbox=x=0:y=ih/2-1:w=iw:h=2:c=yellow@0.7:t=fill',
    ];
    const boxes = areas.map((a) => `drawbox=x=iw*${a.x.toFixed(4)}:y=ih*${a.y.toFixed(4)}:w=iw*${a.w.toFixed(4)}:h=ih*${a.h.toFixed(4)}:c=red:t=3`);
    await ffmpeg(['-i', localPath(still)!, '-vf', [...grid, ...boxes].join(','), '-q:v', '3', out]);
    return (await readFile(out)).toString('base64');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Areas from a request: numbers in range, at least 0.5 % of the frame each side, at most 60 %. */
export function cleanAreas(raw: unknown): { x: number; y: number; w: number; h: number }[] {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > 6) throw new Error('At most 6 areas.');
  return list.map((r, i) => {
    const n = (v: unknown) => Number(v);
    let { x, y, w, h } = { x: n(r?.x), y: n(r?.y), w: n(r?.w), h: n(r?.h) };
    if (![x, y, w, h].every(Number.isFinite)) throw new Error(`Area ${i + 1}: x, y, w and h must be numbers (fractions of the frame, 0–1).`);
    x = Math.min(Math.max(0, x), 1);
    y = Math.min(Math.max(0, y), 1);
    w = Math.min(w, 1 - x);
    h = Math.min(h, 1 - y);
    if (w < 0.005 || h < 0.005) throw new Error(`Area ${i + 1} is too small.`);
    if (w > 0.6 || h > 0.6) throw new Error(`Area ${i + 1} covers more than 60 % of the frame: erasing works for small things (a logo, a date, an object), not half the picture.`);
    return { x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4) };
  });
}
