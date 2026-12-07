import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { run as ffmpeg } from '../render/ffmpeg';
import { localPath } from '../storage';
import { imageBlock, isMock, qcModel, structured } from './analyze';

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

/**
 * How two pictures differ at their edges (a ring 3 cells wide, mostly backdrop) and in
 * overall brightness, on the same grey grid. For a start/end pair: the product in the middle
 * may turn, but the backdrop round it and the light should not change (pair_mismatch).
 */
export async function edgeDifference(aUrl: string, bUrl: string): Promise<{ edge: number; brightness: number } | null> {
  const a = localPath(aUrl);
  const b = localPath(bUrl);
  if (!a || !b) return null;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'edge-'));
  try {
    const [x, y] = await Promise.all([grey(a, dir, 'a'), grey(b, dir, 'b')]);
    if (x.length !== W * H || y.length !== W * H) return null;
    const R = 3;
    let edge = 0;
    let n = 0;
    let shift = 0;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const i = r * W + c;
        shift += y[i] - x[i];
        if (r < R || r >= H - R || c < R || c >= W - R) {
          edge += Math.abs(x[i] - y[i]);
          n++;
        }
      }
    }
    return { edge: edge / n, brightness: shift / (W * H) };
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Below this the redraw MAY be the reference frame handed back — never proof of it.
 * 2026-11-21: Nano Banana edits keep the scene so closely (only the garment
 * changes) that correct redraws read 2.1–5.0 (a fade-to-black end frame 2.1, a
 * black jersey swapped for a black jersey 4.9), while gpt-image's handed-back
 * copies, re-rendered with noise, read 6–15. No pixel measure separates them, so
 * a low reading is settled by looking (stillTheReference).
 */
export const UNCHANGED_BELOW = Number(process.env.SAME_IMAGE_BELOW ?? 10);

const StillModel = z.object({
  replaced: z.boolean().describe('true when the product in NEW is our product (the PRODUCT PHOTOS), false when it is still the reference product'),
  why: z.string().describe('One short sentence: the lettering / colours / marks you compared.'),
});

const STILL_SYSTEM = `An image model was asked to redraw a REFERENCE photo with our product (shown in the PRODUCT PHOTOS) in place of the reference's product, keeping the scene. It sometimes hands the reference back instead, re-rendered almost unchanged.

Decide one thing: is the product in NEW our product, or still the reference's product?
- Compare the product itself: team name and script, numbers, player name, colours, patches, logos. Ignore the set, the light, the framing and any caption text.
- A very dark frame (a fade to black) is normal: look closely at the faint lettering and shapes.
- replaced = true when NEW shows our product's lettering/colours/marks (even if imperfect); false when it still shows the reference's.`;

/**
 * Whether a low-difference redraw really put our product in: Claude compares the
 * product in the new frame against the reference and the product photos. Null when
 * it cannot tell (checks off, mock, error) — the caller then keeps its old rule.
 */
export async function stillTheReference(args: { sceneUrl: string; url: string; photos: string[] }): Promise<boolean | null> {
  if (isMock() || process.env.CLIP_QC === 'off') return null;
  try {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      { type: 'text', text: 'REFERENCE:' },
      await imageBlock(args.sceneUrl),
      { type: 'text', text: 'NEW:' },
      await imageBlock(args.url),
      { type: 'text', text: 'PRODUCT PHOTOS (our product):' },
    ];
    for (const p of args.photos.slice(0, 2)) content.push(await imageBlock(p));
    const out = await structured<z.infer<typeof StillModel>>({ task: 'still-check', system: STILL_SYSTEM, content, format: StillModel, model: qcModel() });
    console.log(`[replica] look at a low-difference redraw: ${out.replaced ? 'our product' : 'still the reference'} (${out.why})`);
    return !out.replaced;
  } catch (err) {
    console.warn('[replica] could not look at the redraw:', err instanceof Error ? err.message : err);
    return null;
  }
}
