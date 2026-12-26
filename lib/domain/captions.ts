/**
 * Caption system.
 *
 * Same shape as the style library on purpose: a small set of presets that
 * cover almost every real ad, then granular controls underneath, and always
 * a way back to the preset. `treatment` is a closed enum rather than free-form
 * styling because these seven cover what performs.
 *
 * Captions are rendered per WORD, driven by the same word timestamps the
 * segmenter used. Get the voiceover stage right once and you get both.
 */
export const CAPTION_TREATMENTS = [
  'white-stroke',
  'yellow-stroke',
  'red-text',
  'white-box',
  'black-box',
  'red-box',
  'soft-rounded',
  // White, regular weight, no outline, a soft shadow: the plain caption of a phone video (copied from references).
  'soft-shadow',
] as const;
export type CaptionTreatment = (typeof CAPTION_TREATMENTS)[number];

export const CAPTION_ANIMATIONS = ['word-pop', 'fade', 'slide-up', 'none'] as const;
export type CaptionAnimation = (typeof CAPTION_ANIMATIONS)[number];

export const CAPTION_CASES = ['original', 'upper', 'lower'] as const;
export type CaptionCase = (typeof CAPTION_CASES)[number];

export const CAPTION_FONTS = ['Poppins', 'Montserrat', 'Inter', 'Anton', 'Bebas Neue'] as const;
export type CaptionFont = (typeof CAPTION_FONTS)[number];

export interface CaptionStyle {
  font: CaptionFont;
  treatment: CaptionTreatment;
  animation: CaptionAnimation;
  case: CaptionCase;
  fill: string;
  outline: string;
  background: string;
  opacity: number;
  /**
   * Copied from a reference video's own captions (lib/social/captionLook.ts).
   * All optional: a style without them is the classic one word at a time,
   * bottom centre.
   *
   *   wordsPerCaption  words shown together (1 = one at a time)
   *   build            the words of a caption appear one by one and stay, till
   *                    the next caption replaces them all
   *   y / height       line centre and capital-letter height, fractions of the frame height
   *   leadS            seconds a caption shows BEFORE its first word is said (negative: after)
   *   inMs             how long the entrance (pop, fade, slide) takes
   */
  wordsPerCaption?: number;
  build?: boolean;
  y?: number;
  height?: number;
  leadS?: number;
  inMs?: number;
  /**
   * On-screen text copied from a reference (a Social clone's look "social"):
   * "reference" (or absent) keeps the reference's measured look; "caption" draws it
   * in this style (font, colours, treatment, case, opacity) at the reference's place
   * and size. Set by the Editor's Inspector when the user restyles; the export
   * (lib/render/captions.ts) and the canvas follow it.
   */
  overlayLook?: 'reference' | 'caption';
}

/** The caption-layout fields above, checked; anything out of range dropped. */
export function captionLayout(v: Record<string, unknown>): Pick<CaptionStyle, 'wordsPerCaption' | 'build' | 'y' | 'height' | 'leadS' | 'inMs'> {
  const num = (k: string, lo: number, hi: number) => (typeof v[k] === 'number' && Number.isFinite(v[k]) && (v[k] as number) >= lo && (v[k] as number) <= hi ? (v[k] as number) : undefined);
  const out: Pick<CaptionStyle, 'wordsPerCaption' | 'build' | 'y' | 'height' | 'leadS' | 'inMs'> = {};
  const w = num('wordsPerCaption', 1, 8);
  if (w !== undefined) out.wordsPerCaption = Math.round(w);
  if (typeof v.build === 'boolean') out.build = v.build;
  const y = num('y', 0.05, 0.95);
  if (y !== undefined) out.y = y;
  const h = num('height', 0.008, 0.12);
  if (h !== undefined) out.height = h;
  const lead = num('leadS', -0.5, 0.5);
  if (lead !== undefined) out.leadS = lead;
  const ms = num('inMs', 0, 600);
  if (ms !== undefined) out.inMs = Math.round(ms);
  return out;
}

export interface CaptionChunk {
  start: number;
  end: number;
  /** The words shown, in order; in build mode the last one is the one just added. */
  words: string[];
}

/** A caption ends early at a pause this long, or after a sentence. */
const CHUNK_PAUSE_S = 0.6;

/**
 * What the captions show and when, from the voice's word timings — the export
 * (lib/render/captions.ts) and the editor's preview both draw these.
 * One word at a time unless the style says more; in build mode one event per
 * word, each showing its caption so far.
 */
export function captionChunks(words: { word: string; start: number; end: number }[], style: Pick<CaptionStyle, 'wordsPerCaption' | 'build' | 'leadS'>): CaptionChunk[] {
  const per = Math.max(1, Math.min(8, Math.round(style.wordsPerCaption ?? 1)));
  const lead = style.leadS ?? 0;
  const list = words.filter((w) => w.word.trim());
  if (per === 1 && !lead) return list.map((w) => ({ start: w.start, end: Math.max(w.end, w.start + 0.06), words: [w.word] }));
  // Group: up to `per` words, broken early at a pause or the end of a sentence.
  const groups: (typeof list)[] = [];
  for (const w of list) {
    const g = groups[groups.length - 1];
    const prev = g?.[g.length - 1];
    if (!g || g.length >= per || w.start - prev!.end > CHUNK_PAUSE_S || /[.!?]["')\]]*$/.test(prev!.word)) groups.push([w]);
    else g.push(w);
  }
  const out: CaptionChunk[] = [];
  groups.forEach((g, gi) => {
    const next = groups[gi + 1];
    // Held till the next caption shows (a short pause does not blank the screen), else a beat after its last word.
    const last = g[g.length - 1];
    const holdTo = next && next[0].start - last.end <= CHUNK_PAUSE_S ? next[0].start - lead : last.end + 0.15;
    // leadS > 0: the caption shows that long before its word is said.
    const shift = (t: number) => Math.max(0, t - lead);
    if (style.build && g.length > 1) {
      g.forEach((w, k) => {
        const end = k + 1 < g.length ? shift(g[k + 1].start) : Math.max(shift(w.start) + 0.06, holdTo);
        out.push({ start: shift(w.start), end: Math.max(end, shift(w.start) + 0.06), words: g.slice(0, k + 1).map((x) => x.word) });
      });
    } else {
      out.push({ start: shift(g[0].start), end: Math.max(holdTo, shift(g[0].start) + 0.06), words: g.map((x) => x.word) });
    }
  });
  // Never two at once: each ends where the next begins.
  for (let i = 0; i + 1 < out.length; i++) if (out[i].end > out[i + 1].start) out[i].end = Math.max(out[i].start + 0.04, out[i + 1].start);
  return out;
}

export interface CaptionPreset {
  id: string;
  name: string;
  style: CaptionStyle;
}

export const CAPTION_PRESETS: CaptionPreset[] = [
  {
    id: 'big-white-pop',
    name: 'Big White Pop',
    style: {
      font: 'Poppins',
      treatment: 'white-stroke',
      animation: 'word-pop',
      case: 'original',
      fill: '#FFFFFF',
      outline: '#000000',
      background: 'transparent',
      opacity: 1,
    },
  },
  {
    id: 'yellow-word-pop',
    name: 'Yellow Word Pop',
    style: {
      font: 'Montserrat',
      treatment: 'yellow-stroke',
      animation: 'word-pop',
      case: 'upper',
      fill: '#FFD400',
      outline: '#000000',
      background: 'transparent',
      opacity: 1,
    },
  },
  {
    id: 'black-box',
    name: 'Black Box',
    style: {
      font: 'Inter',
      treatment: 'black-box',
      animation: 'fade',
      case: 'original',
      fill: '#FFFFFF',
      outline: 'transparent',
      background: '#000000',
      opacity: 1,
    },
  },
  {
    id: 'red-alert',
    name: 'Red Alert',
    style: {
      font: 'Anton',
      treatment: 'red-text',
      animation: 'word-pop',
      case: 'upper',
      fill: '#FF3830',
      outline: '#FFFFFF',
      background: 'transparent',
      opacity: 1,
    },
  },
];

const PRESET_BY_ID = new Map(CAPTION_PRESETS.map((p) => [p.id, p]));
export function getCaptionPreset(id: string): CaptionPreset | undefined {
  return PRESET_BY_ID.get(id);
}

/** Colours a treatment implies, used by "Reset colours to treatment". */
export function treatmentColours(
  t: CaptionTreatment,
): Pick<CaptionStyle, 'fill' | 'outline' | 'background'> {
  switch (t) {
    case 'white-stroke':
      return { fill: '#FFFFFF', outline: '#000000', background: 'transparent' };
    case 'yellow-stroke':
      return { fill: '#FFD400', outline: '#000000', background: 'transparent' };
    case 'red-text':
      return { fill: '#FF3830', outline: '#FFFFFF', background: 'transparent' };
    case 'white-box':
      return { fill: '#000000', outline: 'transparent', background: '#FFFFFF' };
    case 'black-box':
      return { fill: '#FFFFFF', outline: 'transparent', background: '#000000' };
    case 'red-box':
      return { fill: '#FFFFFF', outline: 'transparent', background: '#FF3830' };
    case 'soft-rounded':
      return { fill: '#111111', outline: 'transparent', background: '#FFFFFFEE' };
    case 'soft-shadow':
      return { fill: '#FFFFFF', outline: 'transparent', background: 'transparent' };
  }
}

/**
 * A title held on screen for the whole ad — the hook line above the captions.
 * Stored in projects.headline (jsonb). It takes its look from the caption style
 * so the two never clash; only the words are its own.
 */
/**
 * Where and how a shot's on-screen text sits (Social copies the reference's).
 *
 *   position/size  coarse placement, editable on the plan page.
 *   y/height       the reference's own text, measured: line centre and capital
 *                  height as fractions of the frame height. Used when present —
 *                  "medium" put a 40px caption at 120px.
 *   look           'social': the plain caption look of Instagram/TikTok (white,
 *                  regular weight, soft shadow) instead of the ad caption preset.
 */
export interface OverlayStyle {
  position: 'top' | 'middle' | 'bottom';
  size: 'small' | 'medium' | 'large';
  y?: number;
  height?: number;
  look?: 'social';
  /** Text colour, '#RRGGBB', drawn with a black outline (a reference's yellow title, say); the style's own colour when absent. */
  colour?: string;
  /**
   * 'strong': bold with a solid black outline, for text that must read on a
   * light set — the social look's faint edge vanished on a white wall.
   */
  emphasis?: 'strong';
  /** The outline's colour, '#RRGGBB', drawn round `colour` (measured on the reference, lib/social/onScreenText.ts). */
  outline?: string;
  /** A box behind the text, '#RRGGBB' — the reference's caption plate (the TikTok white box). */
  plate?: string;
  /** A soft glow of this colour behind the outlined letters, '#RRGGBB'; the letters are then heavy, as such titles are. */
  glow?: string;
  /** When the text shows inside its shot, seconds from the shot's start (measured); the whole shot when absent. */
  inS?: number;
  outS?: number;
  /** Text written "A → B" (it changes within the shot): the shot seconds each next part starts at. Even parts when absent. */
  splits?: number[];
}

/** How the analysis writes text that changes within a shot: "I've got you → This is the book nook kit". */
export const OVERLAY_PART_BREAK = /\s*→\s*/;

/**
 * A shot's on-screen text as the events it shows as: inside its in/out times,
 * and split at each "→" into parts — at the measured change times, else evenly.
 * The arrow itself is never shown (it was, on every shot whose text changed).
 */
export function overlayParts(startS: number, endS: number, text: string, style?: Pick<OverlayStyle, 'inS' | 'outS' | 'splits'> | null): { start: number; end: number; text: string }[] {
  const dur = endS - startS;
  const parts = text.split(OVERLAY_PART_BREAK).map((p) => p.trim()).filter(Boolean);
  if (!parts.length || !(dur > 0)) return [];
  const within = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= dur;
  let a = within(style?.inS) ? style!.inS! : 0;
  let b = within(style?.outS) ? style!.outS! : dur;
  // A window too short to read is a misreading: the whole shot then.
  if (b - a < Math.min(0.4, dur * 0.5)) [a, b] = [0, dur];
  const cuts = style?.splits?.length === parts.length - 1 && style.splits.every((s, i) => within(s) && s > a && s < b && (i === 0 || s > style.splits![i - 1])) ? style.splits : parts.slice(1).map((_, i) => a + ((b - a) * (i + 1)) / parts.length);
  const edges = [a, ...cuts, b];
  return parts.map((p, i) => ({ start: startS + edges[i], end: startS + edges[i + 1], text: p }));
}

/** Capital-letter height, as a fraction of the frame height, for each coarse size. */
export const OVERLAY_SIZE_HEIGHT = { small: 0.021, medium: 0.035, large: 0.055 } as const;
/** Line centre, as a fraction of the frame height, for each coarse position. */
export const OVERLAY_POSITION_Y = { top: 0.115, middle: 0.5, bottom: 0.76 } as const;
/** A font's capital letters are about this fraction of its em size. */
export const CAP_HEIGHT_PER_EM = 0.7;

/** Measured where there is a measurement, from the coarse choice otherwise. */
export function overlayPlacement(s: OverlayStyle): { y: number; height: number } {
  const ok = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && n >= lo && n <= hi;
  return {
    y: ok(s.y, 0.02, 0.98) ? s.y : OVERLAY_POSITION_Y[s.position],
    height: ok(s.height, 0.005, 0.2) ? s.height : OVERLAY_SIZE_HEIGHT[s.size],
  };
}

/** A glowing title's letters sit this much closer, as a fraction of its font size: such titles are set tight. */
export const GLOW_TITLE_TIGHTEN = 0.03;

/**
 * How much smaller to draw a glowing title so it stays on one line, as in the
 * reference: our words are often a few letters longer than theirs. 1 when it
 * fits, or when it would need to shrink so much that wrapping reads better.
 * `fontToWidth`: the export's font size as a fraction of the frame's width.
 */
export function glowTitleScale(text: string, fontToWidth: number): number {
  const chars = Math.max(...text.split('\n').map((l) => l.trim().length), 1);
  // Measured on the heavy face: a letter takes about 0.385 of the font size.
  const scale = 0.9 / (chars * fontToWidth * (0.385 - GLOW_TITLE_TIGHTEN));
  return scale >= 1 || scale < 0.75 ? 1 : scale;
}

export interface Headline {
  text: string;
}

export const HEADLINE_MAX_CHARS = 80;

/** Whatever is in the jsonb column, as a headline worth drawing — or null. */
export function parseHeadline(value: unknown): Headline | null {
  const text = (value as { text?: unknown } | null)?.text;
  if (typeof text !== 'string') return null;
  const trimmed = text.trim().slice(0, HEADLINE_MAX_CHARS);
  return trimmed ? { text: trimmed } : null;
}

/**
 * Text as it can actually be drawn into the video: emoji removed, spaces
 * tidied. The renderer's fonts have no emoji glyphs, so "Jersey 💀🌼" came out
 * as "Jersey" in the export while the browser canvas showed the emoji — the
 * preview promised something the file did not have. Both sides use this.
 */
export function displayText(text: string): string {
  // Line breaks typed into the text are kept (a two-line title, as the
  // reference had it); any other run of spaces becomes one.
  return text
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\u20e3]/gu, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}
