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
