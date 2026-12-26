import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { socialProjects } from '../db/schema';
import type { ImageProvider } from '../providers';
import { throwIfCancelled } from '../providers/cancel';
import { run as ffmpeg } from '../render/ffmpeg';
import { removeLetterbox } from '../render/letterbox';
import { localPath, persistRemote, save } from '../storage';
import { imageBlock, isMock, qcModel, structured } from './analyze';
import { pullsOut } from './cameraPath';

/**
 * A shot whose camera pulls out: its start frame is cut from its end frame.
 *
 * Drawn each on its own, the two were two views of the product (a close-up from an angle, the
 * whole from the front) and the video model crossfaded between them mid-move. With the start cut
 * from the end — every window and tree in the same place — it made one clean pull-out, first take
 * (Ginzan book nook shot 3, 2026-12-26: 1 clip each way, same model, same end frame).
 */

/** How much of the end frame's width the reference's start covers (0.5 = it pulls out 2×); null when the shot does not pull out or it is not known. */
export async function pullOutScale(seg: { runId: string; startS: number; refStartS?: number | null; needsEndFrame: boolean; sceneEndUrl: string | null }): Promise<number | null> {
  if (!seg.needsEndFrame || !seg.sceneEndUrl) return null;
  const [p] = await db.select({ analysis: socialProjects.analysis }).from(socialProjects).where(eq(socialProjects.runId, seg.runId));
  const detected = (p?.analysis as { detected?: { startS: number; camera?: { kind?: string; zoom: number } | null }[] } | null | undefined)?.detected;
  const at = seg.refStartS ?? seg.startS;
  const camera = detected?.find((d) => Math.abs(d.startS - at) < 0.05)?.camera;
  return camera && pullsOut(camera) ? 1 + camera.zoom : null;
}

export interface Cut {
  x: number;
  y: number;
  /** Share of the end frame's width and height (the same: the aspect stays). */
  size: number;
}

/** The place asked for, kept inside the frame and near the reference's own move. */
export function cutOf(at: { centerX: number; centerY: number; size: number }, scale: number): Cut {
  const size = Math.min(0.8, Math.max(0.3, scale * 0.65, Math.min(scale * 1.15, at.size)));
  const place = (c: number) => Math.min(1 - size, Math.max(0, c - size / 2));
  return { x: place(at.centerX), y: place(at.centerY), size };
}

const PlaceModel = z.object({
  possible: z.boolean().describe('false when the start shows something the END FRAME does not have anywhere (a hand, a person, another side or state of the product)'),
  centerX: z.number().describe('Centre of the part to cut out, 0 (left) to 1 (right) of the END FRAME'),
  centerY: z.number().describe('Centre of the part to cut out, 0 (top) to 1 (bottom) of the END FRAME'),
  size: z.number().describe("The part's width as a share of the END FRAME's width; its height is the same share of the height"),
  why: z.string().describe('One short sentence.'),
});

const PLACE_SYSTEM = `A camera starts close on a product and pulls straight back until the whole product is in view. OUR END FRAME is where it lands. Choose the part of OUR END FRAME the camera starts on: it is cut out and becomes the first frame of the shot.
- It shows what THE START SHOULD SHOW asks for: that part of the product, about as close as the REFERENCE START is to the REFERENCE END.
- What the text says must not be visible (the wall, the base, the table, an edge of the product) stays outside the part, even if it must then be cut a little closer.
- possible = false only when the start needs something our end frame does not have.`;

/** How alike two pictures' layouts are (−1 to 1), whatever their brightness and contrast: the correlation of their outlines on a small grid. */
export async function layoutMatch(aFile: string, bFile: string): Promise<number> {
  const read = (f: string) => outlines(f);
  const [a, b] = await Promise.all([read(aFile), read(bFile)]);
  const mean = (v: Buffer) => v.reduce((n, x) => n + x, 0) / v.length;
  const [ma, mb] = [mean(a), mean(b)];
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

async function outlines(file: string): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'layout-'));
  try {
    await ffmpeg(['-i', file, '-frames:v', '1', '-vf', 'scale=270:480,format=gray,sobel,scale=90:160:flags=area', '-f', 'rawvideo', 'o.raw'], { cwd: dir });
    return await readFile(path.join(dir, 'o.raw'));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
/** Under this the model moved things: its picture laid over the cut would show double. */
export const LAYOUT_SAME = 0.55;

const SHARPEN = 'Image 1 gives the exact composition: camera position, framing and crop, with every part of the product where image 1 has it, at the same size. It is an enlarged, soft part of image 2, the whole photograph. Make image 1 into a real macro photograph taken with a phone: natural, restrained colours as in image 2, light that falls off softly, real shadows between the parts, true material texture. Not an illustration, not HDR, not over-sharpened. Lettering and marks stay exactly as in image 2. Nothing added, nothing moved. No text, captions or watermarks.';

/** The start frame cut from `endUrl` and drawn sharp, or null when the shot's start is not in the end frame (the caller draws it on its own). */
export async function startFromEnd(args: {
  endUrl: string;
  sceneUrl: string;
  sceneEndUrl: string;
  /** What the start frame should show (the frame's own instruction). */
  instruction: string;
  scale: number;
  image: ImageProvider;
  aspectRatio: '9:16' | '1:1' | '16:9';
  beforeCall?: () => Promise<void>;
}): Promise<string | null> {
  const file = localPath(args.endUrl);
  if (!file || isMock()) return null;
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: 'text', text: 'REFERENCE START:' },
    await imageBlock(args.sceneUrl),
    { type: 'text', text: 'REFERENCE END:' },
    await imageBlock(args.sceneEndUrl),
    { type: 'text', text: 'OUR END FRAME:' },
    await imageBlock(args.endUrl),
    { type: 'text', text: `THE START SHOULD SHOW:\n${args.instruction}\n\nThe reference's start covers ${Math.round(args.scale * 100)}% of the width of its end.` },
  ];
  const at = await structured<z.infer<typeof PlaceModel>>({ task: 'pull-out-start', system: PLACE_SYSTEM, content, format: PlaceModel, model: qcModel() });
  console.log(`[replica] pull-out: the start ${at.possible ? 'is cut from the end frame' : 'is not in the end frame'} (${at.why})`);
  if (!at.possible) return null;
  const cut = cutOf(at, args.scale);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pull-out-'));
  try {
    const soft = path.join(dir, 'cut.png');
    const n = (v: number) => v.toFixed(4);
    await ffmpeg(['-i', file, '-vf', `crop=iw*${n(cut.size)}:ih*${n(cut.size)}:iw*${n(cut.x)}:ih*${n(cut.y)},scale=iw/${n(cut.size)}:ih/${n(cut.size)}:flags=lanczos`, '-frames:v', '1', soft]);
    const cutUrl = (await save({ data: await readFile(soft), ext: 'png', key: `pull-out|${args.endUrl}|${n(cut.size)}|${n(cut.x)}|${n(cut.y)}` })).url;
    await args.beforeCall?.();
    const out = await args.image.generate({ prompt: SHARPEN, aspectRatio: args.aspectRatio, referenceUrls: [cutUrl, args.endUrl] });
    throwIfCancelled();
    const sharpUrl = await removeLetterbox(await persistRemote(out.imageUrl, 'jpg'));
    const sharp = localPath(sharpUrl);
    if (!sharp) return sharpUrl;
    const same = await layoutMatch(soft, sharp);
    if (same < LAYOUT_SAME) {
      console.warn(`[replica] pull-out: the sharp picture moved parts of the cut (${same.toFixed(2)}): the cut itself is used`);
      return cutUrl;
    }
    // Its detail, the end frame's colours: alone it came back with moss-green trees where the end's are bright green.
    const mixed = path.join(dir, 'mixed.png');
    await ffmpeg(['-i', sharp, '-i', soft, '-filter_complex', '[0][1]scale2ref[a][b];[a]setsar=1,format=yuv444p[a1];[b]setsar=1,format=yuv444p[b1];[a1][b1]blend=c0_opacity=0.6:c1_opacity=0.35:c2_opacity=0.35', '-frames:v', '1', mixed]);
    return (await save({ data: await readFile(mixed), ext: 'png', key: `pull-out-mix|${sharpUrl}|${cutUrl}` })).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
