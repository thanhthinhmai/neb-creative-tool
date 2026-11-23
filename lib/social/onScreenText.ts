import { eraseImage } from '../render/inpaint';
import { readText, type TextLine } from '../render/ocr';
import sharp from 'sharp';
import { localPath, save } from '../storage';
import type { DetectedShot } from './video';

/**
 * The reference's on-screen text, measured: OCR (lib/render/ocr.ts) on each
 * shot's first and last frame, and the lines that are the overlay told apart
 * from text printed on the product.
 *
 * The analysis (Claude) says what the overlay text is and roughly where; OCR
 * says exactly where each line is. A line is the overlay when it is the text
 * Claude read as the overlay — compared without accents, spaces or symbols,
 * allowing a slip or two of the reader ("los" read "Ios"):
 *
 *   strong  a long line (≥ STRONG_LEN letters) matching ≥ MATCH, no taller than
 *           a caption (≤ MAX_LINE of the frame);
 *   weak    a short line, accepted only next to a strong one at a similar size.
 *
 * A word of the overlay printed on the product stays product text: "Dodgers",
 * the jersey's own script (18% of the frame high, on its own), was inside the
 * overlay "Dodgers Día de los Muertos Jersey" and matched as a substring —
 * erasing it would have wiped the jersey (calibration on 34 stored shots,
 * 2026-11-23). Measured: the overlay's centre line (textY) and its capital
 * height (textHeight = CAP × the median line box — 0.69 on those shots).
 */

export const TEXT_LIMITS = {
  strongLen: 10,
  match: 0.8,
  maxLine: 0.12,
  /** A weak line: vertically within this × the strong lines' height of one, at 0.6–1.6× its height. */
  near: 1.5,
  cap: 0.69,
} as const;

export interface OverlayBoxes {
  /** Overlay lines on the shot's first and last frame (fractions of the frame). */
  first: TextLine[];
  last: TextLine[];
}

export const normText = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** How well `o` appears somewhere in `c`: 1 − edits / length of o (free start and end in c). */
export function matchIn(o: string, c: string): number {
  if (!o.length) return 0;
  let prev = new Array(c.length + 1).fill(0);
  for (let i = 1; i <= o.length; i++) {
    const cur = new Array(c.length + 1);
    cur[0] = i;
    for (let j = 1; j <= c.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (o[i - 1] === c[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - Math.min(...prev) / o.length;
}

/** The overlay lines among a frame's OCR lines, given the overlay text the analysis read. */
export function overlayLines(lines: TextLine[], overlayText: string): TextLine[] {
  const L = TEXT_LIMITS;
  const c = normText(overlayText);
  if (c.length < 3) return [];
  const h = (l: TextLine) => l.box.y1 - l.box.y0;
  const scored = lines.map((l) => ({ l, n: normText(l.text) })).filter((x) => x.n.length >= 3 && h(x.l) <= L.maxLine && matchIn(x.n, c) >= L.match);
  const strong = scored.filter((x) => x.n.length >= L.strongLen).map((x) => x.l);
  if (!strong.length) {
    // Short overlays ("NEW DROP"): the whole text read on one line is enough.
    return scored.filter((x) => x.n.length >= Math.min(L.strongLen, Math.max(3, c.length - 2))).map((x) => x.l);
  }
  const hs = strong.map(h).sort((a, b) => a - b);
  const sh = hs[Math.floor(hs.length / 2)];
  const out = [...strong];
  for (const x of scored) {
    if (out.includes(x.l)) continue;
    const near = strong.some((s) => {
      const gap = Math.max(s.box.y0 - x.l.box.y1, x.l.box.y0 - s.box.y1, 0);
      return gap <= L.near * sh && x.l.box.x1 > s.box.x0 && x.l.box.x0 < s.box.x1;
    });
    if (near && h(x.l) >= 0.6 * sh && h(x.l) <= 1.6 * sh) out.push(x.l);
  }
  return out.sort((a, b) => a.box.y0 - b.box.y0);
}

/** The overlay's centre line and capital height, from its lines; null when there are none. */
export function measureOverlay(lines: TextLine[]): { textY: number; textHeight: number } | null {
  if (!lines.length) return null;
  const hs = lines.map((l) => l.box.y1 - l.box.y0).sort((a, b) => a - b);
  const y0 = Math.min(...lines.map((l) => l.box.y0));
  const y1 = Math.max(...lines.map((l) => l.box.y1));
  return { textY: Math.round(((y0 + y1) / 2) * 1000) / 1000, textHeight: Math.round(hs[Math.floor(hs.length / 2)] * TEXT_LIMITS.cap * 1000) / 1000 };
}

/** SOCIAL_OCR=off: keep the analysis's own estimates. */
const ENABLED = (process.env.SOCIAL_OCR ?? 'on') !== 'off';
/** SOCIAL_ERASE_TEXT=off: copy the reference frames with their overlay text left in. */
const ERASE = (process.env.SOCIAL_ERASE_TEXT ?? 'on') !== 'off';

/**
 * The frame with its overlay lines erased (LaMa, lib/render/inpaint.ts), saved; null when there
 * is nothing to erase or it cannot be done. The image model then copies the scene without the
 * reference's caption, which it otherwise redraws (the Rays poster headline, painted out by hand).
 */
async function cleanFrame(url: string | undefined, lines: TextLine[], overlayText: string): Promise<string | null> {
  const f = url ? localPath(url) : null;
  if (!ERASE || !f || !lines.length) return null;
  const rects = await eraseAreas(f, lines, overlayText);
  const png = await eraseImage(f, rects);
  return (await save({ data: png, ext: 'png', key: `social-clean:v2|${url}|${JSON.stringify(rects)}` })).url;
}

/**
 * What to erase for each overlay line: more than the OCR box, which holds the
 * letters only. Tested on four real frames (2026-11-23):
 *   - a glow or outline round the letters (the zip-bag caption left a green
 *     smear): GLOW × the line height all round;
 *   - emoji the caption carries (OCR reads none — 💀🔥 stayed): when the
 *     overlay text has any, EMOJI × the line height either side (1.8 left the 🔥 after the second line);
 *   - a plate behind the text (the TikTok caption's white box stayed, blank):
 *     when the ring just outside the box is one flat colour, the box grows
 *     while the next row or column is mostly that colour, up to PLATE × the
 *     line height a side.
 */
export const ERASE_LIMITS = { glow: 0.25, emoji: 2.5, plate: 2, plateStd: 14, plateNear: 45, plateShare: 0.8 } as const;

export async function eraseAreas(file: string, lines: TextLine[], overlayText: string): Promise<{ x: number; y: number; w: number; h: number }[]> {
  const E = ERASE_LIMITS;
  const { data, info } = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const px = (x: number, y: number) => (y * W + x) * 3;
  const emoji = /\p{Extended_Pictographic}/u.test(overlayText);
  return lines.map((l) => {
    let x0 = Math.round(l.box.x0 * W);
    let x1 = Math.round(l.box.x1 * W);
    let y0 = Math.round(l.box.y0 * H);
    let y1 = Math.round(l.box.y1 * H);
    const lh = y1 - y0;
    // A plate: the ring 2–4 px outside the box is one flat colour.
    const ring: number[][] = [];
    for (let x = Math.max(0, x0 - 4); x < Math.min(W, x1 + 4); x += 2) for (const y of [y0 - 3, y1 + 2]) if (y >= 0 && y < H) ring.push([...data.subarray(px(x, y), px(x, y) + 3)]);
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y += 2) for (const x of [x0 - 3, x1 + 2]) if (x >= 0 && x < W) ring.push([...data.subarray(px(x, y), px(x, y) + 3)]);
    if (ring.length > 8) {
      const mean = [0, 1, 2].map((c) => ring.reduce((s, p) => s + p[c], 0) / ring.length);
      const std = Math.sqrt(ring.reduce((s, p) => s + [0, 1, 2].reduce((t, c) => t + (p[c] - mean[c]) ** 2, 0), 0) / (ring.length * 3));
      if (std <= E.plateStd) {
        const like = (x: number, y: number) => Math.abs(data[px(x, y)] - mean[0]) + Math.abs(data[px(x, y) + 1] - mean[1]) + Math.abs(data[px(x, y) + 2] - mean[2]) <= E.plateNear;
        const rowLike = (y: number) => {
          let n = 0;
          for (let x = x0; x < x1; x++) if (like(x, y)) n++;
          return n >= (x1 - x0) * E.plateShare;
        };
        const colLike = (x: number) => {
          let n = 0;
          for (let y = y0; y < y1; y++) if (like(x, y)) n++;
          return n >= (y1 - y0) * E.plateShare;
        };
        const reach = Math.round(E.plate * lh);
        for (let k = 0; k < reach && y0 > 0 && rowLike(y0 - 1); k++) y0--;
        for (let k = 0; k < reach && y1 < H - 1 && rowLike(y1); k++) y1++;
        for (let k = 0; k < reach && x0 > 0 && colLike(x0 - 1); k++) x0--;
        for (let k = 0; k < reach && x1 < W - 1 && colLike(x1); k++) x1++;
      }
    }
    const g = Math.round(E.glow * lh);
    const side = emoji ? Math.round(E.emoji * lh) : 0;
    x0 = Math.max(0, x0 - g - side);
    x1 = Math.min(W, x1 + g + side);
    y0 = Math.max(0, y0 - g);
    y1 = Math.min(H, y1 + g);
    return { x: x0 / W, y: y0 / H, w: (x1 - x0) / W, h: (y1 - y0) / H };
  });
}

type ShotInfo = { index: number; onScreenText?: string | null; textY?: number | null; textHeight?: number | null; overlayBoxes?: OverlayBoxes; cleanFrames?: CleanFrames };

/** The shot's first and last frames with the overlay erased; null where there was none to erase. */
export interface CleanFrames {
  first: string | null;
  last: string | null;
}

/**
 * The analysis's shots with their overlay measured: textY / textHeight
 * replaced by the OCR's where the overlay was found, and its boxes kept
 * (overlayBoxes, for erasing it from the frames the image model copies).
 * Never throws: OCR that cannot run leaves the analysis as it was.
 */
export async function measureOnScreenText<S extends ShotInfo>(shots: S[], detected: DetectedShot[], log: (line: string) => void = console.log): Promise<S[]> {
  if (!ENABLED) return shots;
  const out: S[] = [];
  for (const s of shots) {
    const d = detected.find((x) => x.index === s.index);
    if (!s.onScreenText?.trim() || !d) {
      out.push(s);
      continue;
    }
    try {
      const read = async (url?: string) => {
        const f = url ? localPath(url) : null;
        return f ? overlayLines(await readText(f), s.onScreenText!) : [];
      };
      const first = await read(d.firstFrameUrl);
      const last = await read(d.lastFrameUrl);
      const m = measureOverlay(first.length ? first : last);
      const cleanFrames = { first: await cleanFrame(d.firstFrameUrl, first, s.onScreenText!).catch(() => null), last: await cleanFrame(d.lastFrameUrl, last, s.onScreenText!).catch(() => null) };
      out.push({ ...s, ...(m ?? {}), overlayBoxes: { first, last }, ...(cleanFrames.first || cleanFrames.last ? { cleanFrames } : {}) });
    } catch (err) {
      log(`[ocr] shot ${s.index}: on-screen text not measured (${err instanceof Error ? err.message : err})`);
      out.push(s);
    }
  }
  return out;
}
