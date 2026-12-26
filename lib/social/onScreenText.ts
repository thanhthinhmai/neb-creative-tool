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

/** The overlay's look as measured, in the stored analysis (build.ts overlayStyleFor turns it into OverlayStyle). */
export interface TextLook {
  textColour?: string;
  textOutline?: string;
  textPlate?: string;
  /** A coloured glow round the outlined letters. */
  textGlow?: string;
}

const hex = (c: number[]) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
/** How colourful: the widest channel less the narrowest (0–255). */
const chroma = (c: number[]) => Math.max(...c) - Math.min(...c);
const luma = (c: number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const dist = (a: number[], b: number[]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

export const LOOK_LIMITS = {
  /** The plate test, as in eraseAreas. */
  plateStd: 14,
  /** A text pixel on a plate differs from it by more than this. */
  onPlate: 120,
  /** An outline is kept only when its pixels are at least this share of the fill's, and this far darker or lighter. */
  outlineShare: 0.2,
  outlineContrast: 90,
  /** Fill this close to white, with no plate or outline: the default look already is it. */
  white: 232,
  /** A plate inside the box: one colour group holds this share of it, tight to this spread (per channel)… */
  plateShare: 0.5,
  plateSpread: 25,
  /** …that colour carries on just outside the box (this share of the near ring within plateEdge)… */
  plateNear: 0.7,
  /** …and has ended a line height out (this share of that far ring differs by more than plateEdge). */
  plateEdge: 60,
  plateEdgeShare: 0.4,
  /** An outline's pixels lie within 2 px of the fill at least this often. */
  outlineHug: 0.6,
  /** White letters in a coloured outline: this share of the box is white (every channel at least stickerWhite)… */
  stickerWhite: 225,
  stickerFill: 0.12,
  /** …and this share of the pixels just around the letters is one vivid colour (chroma at least vivid). */
  vivid: 120,
  stickerEdge: 0.5,
  /** Its glow: this share of the pixels at the box's top and bottom edges is another vivid colour, and most of the far ring is not. */
  glowNear: 0.4,
  glowFar: 0.25,
} as const;

/**
 * White letters in a vivid outline, with or without a glow round them (a "sticker" title): four
 * layers, where the three groups below took the red outline of a white title for its fill and
 * the clone's hook came out thin red on navy, hardly readable (49ers unboxing, 2026-12-23).
 */
function stickerLook(at: (x: number, y: number) => number[], b: { x0: number; x1: number; y0: number; y1: number }, W: number, H: number): TextLook | null {
  const L = LOOK_LIMITS;
  const bw = b.x1 - b.x0 + 1;
  const bh = b.y1 - b.y0 + 1;
  const white = new Uint8Array(bw * bh);
  let n = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (Math.min(...at(b.x0 + x, b.y0 + y)) >= L.stickerWhite) { white[y * bw + x] = 1; n++; }
  if (n < bw * bh * L.stickerFill) return null;
  // The pixels a few px out from the letters (past the blended edge).
  const r = Math.max(2, Math.round(bh * 0.06));
  const around: number[][] = [];
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (white[y * bw + x]) continue;
    const hit = (d: number) => [[d, 0], [-d, 0], [0, d], [0, -d]].some(([dx, dy]) => x + dx >= 0 && x + dx < bw && y + dy >= 0 && y + dy < bh && white[(y + dy) * bw + x + dx] === 1);
    if (hit(r) && !hit(1)) around.push(at(b.x0 + x, b.y0 + y));
  }
  const channel = (ps: number[][], c: number) => ps.map((q) => q[c]).sort((p, q) => p - q)[Math.floor(ps.length / 2)];
  const middle = (ps: number[][]) => [0, 1, 2].map((c) => channel(ps, c));
  const vivid = around.filter((q) => chroma(q) >= L.vivid);
  if (around.length < 30 || vivid.length < around.length * L.stickerEdge) return null;
  const outline = middle(vivid);
  // One colour, not a colourful picture behind plain white letters.
  if (vivid.filter((q) => dist(q, outline) <= 120).length < around.length * L.stickerEdge) return null;
  const ring = (d: number) => {
    const out: number[][] = [];
    for (let x = b.x0; x <= b.x1; x += 2) for (const y of [b.y0 - d, b.y1 + d]) if (y >= 0 && y < H && x < W) out.push(at(x, y));
    return out;
  };
  const glowing = (ps: number[][]) => ps.filter((q) => chroma(q) >= L.vivid && dist(q, outline) > 120);
  // The OCR box takes in the glow's strong part: read at its edge and a little inside it.
  const near = [...ring(0), ...ring(-Math.round(bh * 0.1))];
  const far = ring(Math.round(bh * 1.2));
  const lit = glowing(near);
  const glow = near.length && lit.length >= near.length * L.glowNear && glowing(far).length <= far.length * L.glowFar ? middle(lit) : null;
  return { textColour: '#FFFFFF', textOutline: hex(outline), ...(glow ? { textGlow: hex(glow) } : {}) };
}

/** The outline of plain white letters drawn with a black line round them. */
export const STROKE = '#000000';

/**
 * White letters in a thin black outline on a light picture. The three colour groups miss it (the
 * light cloth behind joins the letters' group), and the clone's bold outlined title came out thin
 * and soft (Georgia, 2026-12-25). Read from the letters' upper and left edges, where a soft
 * shadow — which falls down and to the right — leaves nothing dark. Only where the picture is
 * light: on a dark one an outline cannot be told from the picture, and another shot says it.
 */
export function blackStroke(at: (x: number, y: number) => number[], b: { x0: number; x1: number; y0: number; y1: number }, W: number, H: number): boolean {
  const lh = b.y1 - b.y0 + 1;
  const near = Math.max(2, Math.round(lh * 0.14));
  const far = Math.max(near + 2, Math.round(lh * 0.32));
  const white = (x: number, y: number) => Math.min(...at(x, y)) >= 215;
  // [left edges, upper edges]: both must carry the line.
  const light = [0, 0];
  const dark = [0, 0];
  for (let y = Math.max(b.y0, far); y <= Math.min(b.y1, H - 1); y++) {
    for (let x = Math.max(b.x0, far); x <= Math.min(b.x1, W - 1); x++) {
      if (!white(x, y)) continue;
      for (const [k, dx, dy] of [[0, -1, 0], [1, 0, -1]]) {
        if (white(x + dx, y + dy)) continue;
        // Past the line the picture must be light again, or there is nothing to tell the line from.
        if (luma(at(x + dx * far, y + dy * far)) < 120) continue;
        light[k]++;
        let low = 255;
        for (let d = 1; d <= near; d++) low = Math.min(low, luma(at(x + dx * d, y + dy * d)));
        if (low < 60) dark[k]++;
      }
    }
  }
  if (process.env.TEXT_DEBUG) console.log(`[look] black line on ${dark} of ${light} light edges`);
  return light[0] + light[1] >= 25 && [0, 1].every((k) => dark[k] >= light[k] * 0.6);
}

/**
 * The overlay's colours, from the pixels inside its OCR boxes:
 *   plate    the ring just outside the box is one flat colour (a plate bigger
 *            than the box), or one tight colour fills most of the box while
 *            the picture just outside differs (the box reaches past a
 *            plate — the TikTok white caption box) → that is the plate, and
 *            the fill is what on it differs most;
 *   no plate the box's pixels in three colour groups (k-means): the group most
 *            of the box's border falls in is the picture behind; of the other
 *            two, a much darker (or lighter) one that is a real share of the
 *            letters is the outline, the other the fill.
 * White text with no plate or outline returns nothing: the social look is that.
 */
export async function textLook(file: string, lines: TextLine[]): Promise<TextLook | null> {
  const L = LOOK_LIMITS;
  if (!lines.length) return null;
  const { data, info } = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const at = (x: number, y: number) => [data[(y * W + x) * 3], data[(y * W + x) * 3 + 1], data[(y * W + x) * 3 + 2]];
  // The largest line speaks for the overlay.
  const l = [...lines].sort((a, b) => (b.box.x1 - b.box.x0) * (b.box.y1 - b.box.y0) - (a.box.x1 - a.box.x0) * (a.box.y1 - a.box.y0))[0];
  const x0 = Math.max(0, Math.floor(l.box.x0 * W));
  const x1 = Math.min(W - 1, Math.ceil(l.box.x1 * W));
  const y0 = Math.max(0, Math.floor(l.box.y0 * H));
  const y1 = Math.min(H - 1, Math.ceil(l.box.y1 * H));
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw * bh < 60) return null;
  const sticker = stickerLook(at, { x0, x1, y0, y1 }, W, H);
  if (sticker) return sticker;
  if (blackStroke(at, { x0, x1, y0, y1 }, W, H)) return { textColour: '#FFFFFF', textOutline: STROKE };
  const grid: number[][] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) grid.push(at(x, y));
  const mean = (ps: number[][]) => [0, 1, 2].map((c) => ps.reduce((sum, q) => sum + q[c], 0) / Math.max(1, ps.length));
  const ring: number[][] = [];
  for (let x = Math.max(0, x0 - 4); x < Math.min(W, x1 + 4); x += 2) for (const y of [y0 - 3, y1 + 3]) if (y >= 0 && y < H) ring.push(at(x, y));
  for (let y = y0; y <= y1; y += 2) for (const x of [x0 - 3, x1 + 3]) if (x >= 0 && x < W) ring.push(at(x, y));
  const ringMean = mean(ring);
  const ringStd = Math.sqrt(ring.reduce((sum, q) => sum + [0, 1, 2].reduce((t, c) => t + (q[c] - ringMean[c]) ** 2, 0), 0) / Math.max(1, ring.length * 3));
  // A plate bigger than the box: the ring outside it is one flat colour.
  if (ring.length > 8 && ringStd <= L.plateStd) {
    const letters = grid.filter((q) => dist(q, ringMean) > L.onPlate);
    if (letters.length >= grid.length * 0.03) return { textPlate: hex(ringMean), textColour: hex(mean(letters)) };
  }
  // Three colour groups (k-means on every other pixel), then every pixel labelled.
  const sample = grid.filter((_, i) => i % 2 === 0);
  const byLuma = [...sample].sort((a, b) => luma(a) - luma(b));
  let cs = [byLuma[0], byLuma[Math.floor(byLuma.length / 2)], byLuma[byLuma.length - 1]].map((q) => [...q]);
  const nearest = (q: number[]) => [0, 1, 2].reduce((best, k) => (dist(q, cs[k]) < dist(q, cs[best]) ? k : best), 0);
  for (let it = 0; it < 8; it++) {
    const lab = sample.map(nearest);
    cs = cs.map((c, k) => {
      const mine = sample.filter((_, i) => lab[i] === k);
      return mine.length ? mean(mine) : c;
    });
  }
  const label = grid.map(nearest);
  const counts = [0, 1, 2].map((k) => label.filter((v) => v === k).length);
  const spread = (k: number) => {
    const mine = grid.filter((_, i) => label[i] === k);
    return mine.reduce((sum, q) => sum + dist(q, cs[k]), 0) / Math.max(1, mine.length) / 3;
  };
  // A plate inside the box (the OCR box reaches past it): one tight colour holds most of the box,
  // and the picture just outside the box is not that colour.
  const dom = counts.indexOf(Math.max(...counts));
  // The plate runs on just outside the box (the box sits inside it) and ends further out: a ring
  // one line height away is mostly another colour. A flat wall or the jersey behind the letters
  // has no such edge.
  const lh = y1 - y0;
  const far: number[][] = [];
  const fx0 = x0 - lh, fx1 = x1 + lh, fy0 = y0 - lh, fy1 = y1 + lh;
  for (let x = Math.max(0, fx0); x < Math.min(W, fx1); x += 2) for (const y of [fy0, fy1]) if (y >= 0 && y < H) far.push(at(x, y));
  for (let y = Math.max(0, fy0); y < Math.min(H, fy1); y += 2) for (const x of [fx0, fx1]) if (x >= 0 && x < W) far.push(at(x, y));
  const nearSame = ring.filter((q) => dist(q, cs[dom]) <= L.plateEdge).length / Math.max(1, ring.length);
  const farDiffers = far.filter((q) => dist(q, cs[dom]) > L.plateEdge).length / Math.max(1, far.length);
  const outsideDiffers = nearSame >= L.plateNear && farDiffers >= L.plateEdgeShare;
  if (process.env.TEXT_DEBUG) console.log(`[look] clusters ${cs.map((c) => hex(c)).join(' ')} counts ${counts.map((c) => (c / grid.length).toFixed(2)).join(' ')} dom ${dom} spread ${spread(dom).toFixed(1)} near same ${nearSame.toFixed(2)} far differs ${farDiffers.toFixed(2)}`);
  if (counts[dom] >= grid.length * L.plateShare && spread(dom) <= L.plateSpread && outsideDiffers) {
    const letters = [0, 1, 2].filter((k) => k !== dom && counts[k] > 0).sort((a, b) => dist(cs[b], cs[dom]) - dist(cs[a], cs[dom]))[0];
    if (letters !== undefined && dist(cs[letters], cs[dom]) >= L.onPlate) return { textPlate: hex(cs[dom]), textColour: hex(cs[letters]) };
  }
  // No plate: the group most of the box's border falls in is the picture behind.
  const bgVotes = [0, 0, 0];
  for (let i = 0; i < grid.length; i++) {
    const x = i % bw;
    const y = Math.floor(i / bw);
    if (x < 2 || bw - 1 - x < 2 || y < 2 || bh - 1 - y < 2) bgVotes[label[i]]++;
  }
  const bg = bgVotes.indexOf(Math.max(...bgVotes));
  const [a, b] = [0, 1, 2].filter((k) => k !== bg).sort((p, q) => counts[q] - counts[p]);
  let fill = a;
  let outline: number | null = null;
  if (counts[b] >= counts[a] * L.outlineShare && Math.abs(luma(cs[a]) - luma(cs[b])) >= L.outlineContrast) {
    const [light, dark] = luma(cs[a]) >= luma(cs[b]) ? [a, b] : [b, a];
    // An outline hugs the letters: most of its pixels lie within 2 px of the fill. The navy of a
    // jersey behind white letters was taken as their outline before this check.
    const hugs = (k: number, other: number) => {
      let n = 0;
      let near = 0;
      for (let i = 0; i < grid.length; i++) {
        if (label[i] !== k) continue;
        n++;
        const x = i % bw;
        const y = Math.floor(i / bw);
        let found = false;
        for (let dy = -2; dy <= 2 && !found; dy++) for (let dx = -2; dx <= 2 && !found; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < bw && yy < bh && label[yy * bw + xx] === other) found = true;
        }
        if (found) near++;
      }
      return n ? near / n : 0;
    };
    fill = light;
    if (hugs(dark, light) >= L.outlineHug) outline = dark;
    else fill = counts[light] >= counts[dark] ? light : dark;
  }
  const f = cs[fill];
  if (outline === null && Math.min(...f) >= L.white) return null;
  return { textColour: hex(f), ...(outline !== null ? { textOutline: hex(cs[outline]) } : {}) };
}

/** When the overlay shows within the shot: in/out and, for text written "A → B", where each part starts (shot seconds). */
export interface TextTimes {
  textIn?: number;
  textOut?: number;
  textSplits?: number[];
}

/** Frames a second read to time the overlay. */
const TIME_FPS = 4;
/** Frames a second each change is then pinned with, between the two coarse frames it falls between. */
const REFINE_FPS = 15;

/**
 * The overlay's timing inside the shot, read from frames TIME_FPS a second —
 * only when the first and last frames say it does not simply span the shot
 * (it is missing at one end, or it changes: "A → B"). Each frame's overlay
 * lines are matched to the parts of the text; the first frame showing any
 * part is the in, the last the out, and the first frame of each later part
 * its split.
 */
export async function textTimes(video: string, startS: number, endS: number, overlayText: string, atFirst: boolean, atLast: boolean): Promise<TextTimes | null> {
  // Each part on its own: a short part ("I've got you") is no strong line against the whole text.
  const parts = overlayText.split(/\s*→\s*/).map((p) => p.trim()).filter((p) => normText(p).length >= 2);
  if (atFirst && atLast && parts.length <= 1) return null;
  const dur = endS - startS;
  if (dur < 0.5) return null;
  const { mkdtemp, readdir, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { run } = await import('../render/ffmpeg');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'text-times-'));
  try {
    // The part whose lines a frame shows most of (by letters matched), or null for none.
    const partOf = async (file: string): Promise<number | null> => {
      const read = await readText(file);
      let part: number | null = null;
      let most = 0;
      parts.forEach((p, k) => {
        const n = overlayLines(read, p).reduce((sum, l) => sum + normText(l.text).length, 0);
        if (n > most) {
          most = n;
          part = k;
        }
      });
      return part;
    };
    // Frames of [fromS, toS) of the shot (shot seconds) at `fps`, each with its time.
    let batch = 0;
    const framesOf = async (fromS: number, toS: number, fps: number): Promise<{ t: number; file: string }[]> => {
      const tag = `b${batch++}`;
      await run(['-ss', (startS + fromS).toFixed(3), '-t', Math.max(0.05, toS - fromS).toFixed(3), '-i', video, '-vf', `fps=${fps}`, path.join(dir, `${tag}-%03d.png`)]);
      const files = (await readdir(dir)).filter((f) => f.startsWith(`${tag}-`)).sort();
      return files.map((f, i) => ({ t: fromS + i / fps, file: path.join(dir, f) }));
    };
    const seen: { t: number; part: number | null }[] = [];
    for (const f of await framesOf(0.04, dur - 0.04, TIME_FPS)) seen.push({ t: f.t, part: await partOf(f.file) });
    if (!seen.some((x) => x.part !== null)) return null;
    // Each change, pinned between the two coarse frames it falls between, REFINE_FPS a second.
    const pin = async (i: number): Promise<number> => {
      const a = seen[i];
      const b = seen[i + 1];
      for (const f of await framesOf(a.t + 1 / REFINE_FPS, b.t, REFINE_FPS)) if ((await partOf(f.file)) === b.part) return f.t;
      return b.t;
    };
    const firstShown = seen.findIndex((x) => x.part !== null);
    const lastShown = seen.length - 1 - [...seen].reverse().findIndex((x) => x.part !== null);
    const textIn = firstShown > 0 ? await pin(firstShown - 1) : 0;
    let textOut = dur;
    if (lastShown < seen.length - 1) {
      // The out: the first fine frame with nothing on screen.
      const a = seen[lastShown];
      const b = seen[lastShown + 1];
      textOut = b.t;
      for (const f of await framesOf(a.t + 1 / REFINE_FPS, b.t, REFINE_FPS)) {
        if ((await partOf(f.file)) === null) {
          textOut = f.t;
          break;
        }
      }
    }
    const textSplits: number[] = [];
    for (let k = 1; k < parts.length; k++) {
      const i = seen.findIndex((x) => x.part === k);
      if (i > 0) textSplits.push(Math.round((await pin(i - 1)) * 100) / 100);
    }
    const round = (v: number) => Math.round(v * 100) / 100;
    const step = 1 / TIME_FPS;
    return {
      ...(textIn > step / 2 ? { textIn: round(textIn) } : {}),
      ...(dur - textOut > step / 2 ? { textOut: round(textOut) } : {}),
      ...(parts.length > 1 && textSplits.length === parts.length - 1 ? { textSplits } : {}),
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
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
export async function measureOnScreenText<S extends ShotInfo>(shots: S[], detected: DetectedShot[], video?: string | null, log: (line: string) => void = console.log): Promise<S[]> {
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
      // Its look (colour, outline, plate) and when it shows.
      const styleFrom = first.length ? d.firstFrameUrl : last.length ? d.lastFrameUrl : undefined;
      const look = styleFrom && localPath(styleFrom) ? await textLook(localPath(styleFrom)!, first.length ? first : last).catch(() => null) : null;
      const times = video && (first.length || last.length) ? await textTimes(video, d.startS, d.endS, s.onScreenText!, first.length > 0, last.length > 0).catch(() => null) : null;
      out.push({ ...s, ...(m ?? {}), ...(look ?? {}), ...(times ?? {}), overlayBoxes: { first, last }, ...(cleanFrames.first || cleanFrames.last ? { cleanFrames } : {}) });
    } catch (err) {
      log(`[ocr] shot ${s.index}: on-screen text not measured (${err instanceof Error ? err.message : err})`);
      out.push(s);
    }
  }
  return oneCaptionLook(oneLookPerText(out));
}

/**
 * The captions of one ad are one style, whatever each says (the user's rule): lines sitting at the same
 * height and about the same size are unified like one text (oneLookPerText). Measured apart, the white
 * captions of the book nook came back brown, dark grey and cream (2026-12-25). A title elsewhere, bigger,
 * on a plate or glowing, keeps its own look.
 */
export function oneCaptionLook<S extends ShotInfo & TextLook>(shots: S[]): S[] {
  const plain = shots.filter((s) => s.onScreenText?.trim() && s.textY != null && s.textHeight != null && !s.textPlate && !s.textGlow);
  let best: S[] = [];
  for (const c of plain) {
    const near = plain.filter((s) => Math.abs(s.textY! - c.textY!) <= 0.03 && Math.max(s.textHeight!, c.textHeight!) <= 1.3 * Math.min(s.textHeight!, c.textHeight!));
    if (near.length > best.length) best = near;
  }
  return best.length < 2 ? shots : unifyLooks(shots, [best]);
}

/** How far apart (luma, 0–255) the fills measured for one text may be before none is believed. */
const LOOK_AGREE = 60;

/**
 * One text running over several shots is one overlay: the same look, place and size on all of
 * them. Each shot is measured on its own frame, and a small line measures differently on each
 * background — and with its emoji inside the OCR box: on a 49ers clone (2026-12-19) one white
 * caption came back brown, cream, pale blue and brown, one shot with a plate, one a size smaller.
 * The place and size are the shots' median. Fills that disagree (more than LOOK_AGREE apart, or a
 * plate on some shots only) are none of them right: the default look (white, no plate) instead.
 */
export function oneLookPerText<S extends ShotInfo & TextLook>(shots: S[]): S[] {
  const groups = new Map<string, S[]>();
  for (const s of shots) {
    const key = s.onScreenText?.trim() ? normText(s.onScreenText) : '';
    if (key) groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return unifyLooks(shots, [...groups.values()]);
}

function unifyLooks<S extends ShotInfo & TextLook>(shots: S[], groups: S[][]): S[] {
  const fix = new Map<S, Partial<S>>();
  for (const group of groups) {
    const measured = group.filter((s) => s.textY != null);
    if (measured.length < 2) continue;
    const median = (vs: number[]) => [...vs].sort((a, b) => a - b)[Math.floor(vs.length / 2)];
    const y = median(measured.map((s) => s.textY!));
    const heights = measured.filter((s) => s.textHeight != null).map((s) => s.textHeight!);
    const height = heights.length ? median(heights) : null;
    const lumaOf = (c?: string) => {
      const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(c ?? '#FFFFFF');
      return m ? luma([parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]) : 255;
    };
    const lumas = measured.map((s) => lumaOf(s.textColour));
    const plates = measured.filter((s) => s.textPlate).length;
    const agree = Math.max(...lumas) - Math.min(...lumas) <= LOOK_AGREE && (plates === 0 || plates === measured.length);
    // Agreeing: the look of the shot with the median fill.
    const pick = measured[lumas.indexOf(median(lumas))];
    // One shot alone can take a dark thing behind the letters for their line: most of the shots must say it.
    const strokes = measured.filter((s) => s.textOutline === STROKE);
    const stroked = strokes.length > measured.length / 2 ? strokes[0] : null;
    const look: TextLook = !stroked && strokes.length && plates === 0 ? {} : stroked && plates === 0 ? { textColour: stroked.textColour, textOutline: STROKE } : agree ? { textColour: pick.textColour, textOutline: pick.textOutline, textPlate: pick.textPlate, textGlow: pick.textGlow } : {};
    for (const s of group) fix.set(s, { textY: y, ...(height != null ? { textHeight: height } : {}), textColour: look.textColour, textOutline: look.textOutline, textPlate: look.textPlate, textGlow: look.textGlow } as Partial<S>);
  }
  return shots.map((s) => {
    const f = fix.get(s);
    if (!f) return s;
    const next = { ...s, ...f };
    for (const k of ['textColour', 'textOutline', 'textPlate', 'textGlow'] as const) if (next[k] == null) delete next[k];
    return next;
  });
}
