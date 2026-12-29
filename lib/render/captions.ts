import {
  CAP_HEIGHT_PER_EM,
  captionChunks,
  displayText,
  GLOW_TITLE_TIGHTEN,
  glowTitleScale,
  overlayPlacement,
  type CaptionStyle,
  type Headline,
  type OverlayStyle,
} from '../domain/captions';
import { safeZone } from '../domain/safeZone';
import type { WordTiming } from '../domain/types';

/**
 * Caption style + word timings -> an ASS subtitle file.
 *
 * ASS rather than a chain of `drawtext` filters: a two-minute ad has ~330
 * words, and 330 drawtext filters is both unreadable and slow. libass renders
 * the whole track in one filter, and it is the only option here that supports
 * outlines, boxes and per-word timing at once.
 *
 * The word timings come straight from the audio master, so the captions are
 * aligned to the same source of truth as the clip boundaries. Nothing here
 * re-derives timing.
 */

/** ASS wants &HAABBGGRR — BGR order, and alpha inverted (00 = opaque). */
function assColour(hex: string, alpha = 1): string {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex.trim());
  if (!m) return '&H00FFFFFF';
  const [r, g, b] = [0, 2, 4].map((i) => m[1].slice(i, i + 2));
  const a = Math.round((1 - Math.min(1, Math.max(0, alpha))) * 255)
    .toString(16)
    .padStart(2, '0');
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

function isTransparent(v: string): boolean {
  return !v || v === 'transparent';
}

function timecode(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  // ASS uses centiseconds, h:mm:ss.cc with a single-digit hour.
  return `${h}:${String(m).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

function applyCase(word: string, mode: CaptionStyle['case']): string {
  if (mode === 'upper') return word.toUpperCase();
  if (mode === 'lower') return word.toLowerCase();
  return word;
}

/** Commas and braces are ASS syntax; a stray one breaks the whole line. */
function escapeText(word: string): string {
  // A line break kept by displayText is an ASS hard break.
  return word.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, '\\N');
}

/** One shot's on-screen text. Without a look: the caption preset, bottom/medium by default. */
export type Overlay = { start: number; end: number; text: string } & Partial<OverlayStyle>;

/**
 * The font of the social caption look. libass finds it among the system's
 * fonts; Segoe UI is on every Windows machine and close to Instagram's own
 * caption face. A name it cannot find falls back to its default sans.
 */
const SOCIAL_FONT = process.env.SOCIAL_OVERLAY_FONT ?? 'Segoe UI Semibold';

/** A glowing title's heavy face (OverlayStyle.glow). */
const HEAVY_FONT = 'Segoe UI Black';

/**
 * Back-to-back shots with the same text and style become one event. In the
 * reference the caption stays up across the cut; as one event per shot it
 * faded out and in again at every cut.
 */
export function mergeOverlays(list: Overlay[]): Overlay[] {
  const same = (a: Overlay, b: Overlay) =>
    a.text.trim() === b.text.trim() &&
    a.position === b.position &&
    a.size === b.size &&
    a.y === b.y &&
    a.height === b.height &&
    a.look === b.look &&
    a.colour === b.colour &&
    a.outline === b.outline &&
    a.plate === b.plate &&
    a.glow === b.glow &&
    Math.abs(a.end - b.start) < 0.02;
  const out: Overlay[] = [];
  for (const o of [...list].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && same(last, o)) last.end = o.end;
    else out.push({ ...o });
  }
  return out;
}

export function buildAss(args: {
  style: CaptionStyle;
  words: WordTiming[];
  width: number;
  height: number;
  /** Strip terminal punctuation, as the on-canvas preview does. */
  stripPunctuation?: boolean;
  /** Held on screen from 0 to durationS, top centre. */
  headline?: Headline | null;
  /**
   * Per-shot on-screen text (Social): each held for its shot, larger than the
   * captions and placed in the lower third. On and off at once, as platform text is: the 0.12 s
   * fade used until 2026-12-28 showed next to references whose text stands from the first frame.
   */
  overlays?: Overlay[];
  durationS?: number;
}): string {
  const { style, words, width, height } = args;

  // A box treatment is BorderStyle 3 (opaque box); everything else is an
  // outline. Getting this wrong is what makes captions look washed out.
  const boxed = style.treatment.endsWith('-box') || style.treatment === 'soft-rounded';
  const borderStyle = boxed ? 3 : 1;
  // soft-shadow: regular weight, a faint dark edge and a soft shadow — no hard outline.
  const soft = style.treatment === 'soft-shadow';
  const outline = boxed ? 4 : soft ? Math.max(1, Math.round(width / 900)) : Math.max(2, Math.round(width / 180));
  const shadow = soft ? Math.max(1, Math.round(width / 400)) : 0;

  const fontSize = Math.round(height / 20);
  // Preset captions, the headline and coarse on-screen text stay clear of the
  // platform UI (lib/domain/safeZone.ts); the per-shot text sits a line above the captions.
  const zone = safeZone(width, height);
  const marginV = Math.round(height * zone.bottom);
  const marginX = Math.round(width * zone.left);
  const overlayMarginV = Math.round(height * (zone.bottom + 0.08));

  const primary = assColour(style.fill, style.opacity);
  const outlineColour = boxed
    ? assColour(isTransparent(style.background) ? '#000000' : style.background, style.opacity)
    : soft
      ? assColour('#000000', 0.45 * style.opacity)
      : assColour(isTransparent(style.outline) ? '#000000' : style.outline, style.opacity);
  const back = assColour(isTransparent(style.background) ? '#000000' : style.background, boxed ? style.opacity : soft ? 0.4 * style.opacity : 0.5);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour,' +
      ' Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline,' +
      ' Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${style.font},${fontSize},${primary},${primary},${outlineColour},${back},` +
      `${soft ? 0 : -1},0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},2,${marginX},${marginX},${marginV},1`,
    // Per-shot text: the caption look, larger, lower third (alignment 2).
    `Style: Overlay,${style.font},${Math.round(fontSize * 1.25)},${primary},${primary},${outlineColour},${back},` +
      `-1,0,0,0,100,100,0,0,${borderStyle},${outline},0,2,${marginX},${marginX},${overlayMarginV},1`,
    // The social caption look: white, regular weight, a faint dark edge and a
    // soft shadow — not the ad caption preset. Sized and placed per event.
    `Style: Social,${SOCIAL_FONT},${Math.round(height * 0.03)},&H00FFFFFF,&H00FFFFFF,&H90000000,&HA0000000,` +
      `0,0,0,0,100,100,0,0,1,${Math.max(1, Math.round(width / 900))},${Math.max(1, Math.round(width / 540))},5,${Math.round(width * 0.06)},${Math.round(width * 0.06)},0,1`,
    // The social look on a plate (the reference's caption box): BorderStyle 3 draws the outline
    // colour as an opaque box round the text, padded by Outline; no shadow.
    `Style: SocialPlate,${SOCIAL_FONT},${Math.round(height * 0.03)},&H00000000,&H00000000,&H00FFFFFF,&H00000000,` +
      `0,0,0,0,100,100,0,0,3,${Math.max(4, Math.round(width / 70))},0,5,${Math.round(width * 0.06)},${Math.round(width * 0.06)},0,1`,
    // Same look as the captions, smaller, anchored top centre (alignment 8).
    `Style: Head,${style.font},${Math.round(fontSize * 0.8)},${primary},${primary},${outlineColour},${back},` +
      `-1,0,0,0,100,100,0,0,${borderStyle},${outline},0,8,${marginX},${marginX},${Math.round(height * zone.top)},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  // The caption anchor: bottom centre, marginV up from the bottom edge.
  const cx = Math.round(width / 2);
  const cy = height - marginV;

  const pop = style.animation === 'word-pop';
  const fade = style.animation === 'fade';
  const slide = style.animation === 'slide-up';
  // Entrance length: the reference's own when measured (style.inMs), else the classic 120 / 80 / 140 ms.
  const inMs = (fallback: number) => (typeof style.inMs === 'number' ? Math.max(0, Math.round(style.inMs)) : fallback);

  // Placed where the reference's captions sat (style.y, centre; style.height, capital height), else bottom centre.
  const placed = typeof style.y === 'number';
  const ax = cx;
  const ay = placed ? Math.round(style.y! * height) : cy;
  const at = placed ? `\\an5\\pos(${ax},${ay})` : '';
  // Several words at once wrap (\q0) rather than run off the frame (the script's WrapStyle 2 suits one word).
  const wrap = ((style.wordsPerCaption ?? 1) > 1 ? '\\q0' : '') + (soft ? '\\blur2' : '');
  const fsTag = typeof style.height === 'number' ? `\\fs${Math.round((style.height * height) / CAP_HEIGHT_PER_EM)}` : '';
  const clean = (word: string) => {
    let text = applyCase(word, style.case);
    if (args.stripPunctuation !== false) text = text.replace(/[.,!?;:]+$/, '');
    return escapeText(text).trim();
  };

  const events = captionChunks(words, style)
    .map((c) => {
      const shown = c.words.map(clean).filter(Boolean);
      if (!shown.length) return null;
      // Guard against zero- or negative-length events, which libass drops
      // silently — a word that never appears is worse than a slightly long one.
      const start = c.start;
      const end = Math.max(c.end, c.start + 0.06);

      // Building up word by word: the earlier words sit still, only the new one enters.
      const building = style.build && shown.length > 1;
      let tags = '';
      if (pop) {
        // Overshoot then settle, inside the entrance.
        const t = `\\fscx112\\fscy112\\t(0,${inMs(120)},\\fscx100\\fscy100)`;
        if (building) {
          const head = shown.slice(0, -1).join(' ');
          return `Dialogue: 0,${timecode(start)},${timecode(end)},Cap,,0,0,0,,{${wrap}${at}${fsTag}}${head} {${t}}${shown[shown.length - 1]}`;
        }
        tags = t;
      } else if (fade) {
        const ms = inMs(80);
        if (building) {
          const head = shown.slice(0, -1).join(' ');
          return `Dialogue: 0,${timecode(start)},${timecode(end)},Cap,,0,0,0,,{${wrap}${at}${fsTag}}${head} {\\alpha&HFF&\\t(0,${ms},\\alpha&H00&)}${shown[shown.length - 1]}`;
        }
        tags = `\\fad(${ms},80)`;
      } else if (slide && !building) {
        // \move takes ABSOLUTE coordinates of the anchor point, not an offset.
        // It used to be \move(0,20,0,0,…), which put every word's bottom-centre
        // at the top-left corner of the frame — off screen in the export while
        // the canvas preview looked fine.
        return `Dialogue: 0,${timecode(start)},${timecode(end)},Cap,,0,0,0,,{${wrap}${placed ? '\\an5' : ''}${fsTag}\\move(${ax},${ay + 20},${ax},${ay},0,${inMs(140)})}${shown.join(' ')}`;
      }
      return `Dialogue: 0,${timecode(start)},${timecode(end)},Cap,,0,0,0,,{${wrap}${at}${fsTag}${tags}}${shown.join(' ')}`;
    })
    .filter(Boolean);

  const head =
    args.headline && args.durationS && args.durationS > 0
      ? [
          `Dialogue: 1,${timecode(0)},${timecode(args.durationS)},Head,,0,0,0,,` +
            escapeText(applyCase(args.headline.text, style.case)),
        ]
      : [];

  // Where a copied shot's text sat in the reference: \an picks the anchor
  // (8 top, 5 middle, 2 bottom) and \pos puts it there; \fs scales from the
  // Overlay style's size.
  const overlayFs = Math.round(fontSize * 1.25);
  const SIZE = { small: 0.5, medium: 1, large: 1.4 } as const;
  const placeOverlay = (o: Overlay) => {
    const fs = o.size && o.size !== 'medium' ? `\\fs${Math.round(overlayFs * SIZE[o.size])}` : '';
    if (!o.position || o.position === 'bottom') return fs;
    return o.position === 'top'
      ? `\\an8\\pos(${cx},${Math.round(height * Math.max(0.085, zone.top))})${fs}`
      : `\\an5\\pos(${cx},${Math.round(height / 2)})${fs}`;
  };

  // A colour as ASS writes it (&HBBGGRR&), or null.
  const hexToAss = (hex?: string) => {
    const m = hex?.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    return m ? `&H${m[3]}${m[2]}${m[1]}&` : null;
  };
  // An overlay's own colour, outlined in its measured outline colour, else in black.
  const tint = (o: Overlay) => {
    const fill = hexToAss(o.colour);
    const edge = hexToAss(o.outline);
    if (!fill && !edge) return '';
    return `${fill ? `\\1c${fill}` : ''}\\3c${edge ?? '&H000000&'}${edge ? `\\3a&H00&\\bord${Math.max(2, Math.round(width / 300))}` : ''}`;
  };

  // The social look's faint edge and soft shadow vanished on a light set (a
  // white wall behind the text): "strong" is bold with a solid black outline.
  const emphasis = (o: Overlay) =>
    o.emphasis === 'strong' ? `\\b1\\bord${Math.max(2, Math.round(width / 240))}\\3c&H000000&\\3a&H00&\\shad0\\blur0.6` : '\\blur2';

  const overlayEvents = mergeOverlays(args.overlays ?? [])
    .filter((o) => o.text.trim() && o.end > o.start)
    .map((o) => {
      // \q0: wrap this line. The script-wide WrapStyle 2 (no wrapping) suits
      // one-word captions, but a sentence of on-screen text ran off both
      // edges of the frame.
      const times = `${timecode(o.start)},${timecode(o.end)}`;
      if (o.look === 'social') {
        // Centred on the reference's measured line, at its letter height, in
        // the reference's own case.
        const at = overlayPlacement({ position: o.position ?? 'bottom', size: o.size ?? 'medium', y: o.y, height: o.height });
        const fs = Math.round((at.height * height) / CAP_HEIGHT_PER_EM);
        if (style.overlayLook === 'caption') {
          // Restyled in the Editor: the caption look (Overlay style: font, colours, treatment,
          // opacity) and case, at the reference's measured line and letter height.
          return (
            `Dialogue: 2,${times},Overlay,,0,0,0,,{\\q0\\an5\\pos(${cx},${Math.round(at.y * height)})\\fs${fs}}` +
            escapeText(applyCase(displayText(o.text), style.case))
          );
        }
        const plate = hexToAss(o.plate);
        if (plate) {
          // On the reference's plate: its box colour behind the text, the text in its colour (black by default).
          return (
            `Dialogue: 2,${times},SocialPlate,,0,0,0,,{\\q0\\an5\\pos(${cx},${Math.round(at.y * height)})\\fs${fs}\\1c${hexToAss(o.colour) ?? '&H000000&'}\\3c${plate}\\bord${Math.max(4, Math.round(fs * 0.28))}}` +
            escapeText(displayText(o.text))
          );
        }
        const glow = hexToAss(o.glow);
        if (glow) {
          // Two copies: the glow (a wide blurred outline, no letters) under the outlined letters.
          const title = displayText(o.text);
          const tfs = Math.round(fs * glowTitleScale(title, fs / width));
          const place = `\\q0\\an5\\pos(${cx},${Math.round(at.y * height)})\\fn${HEAVY_FONT}\\fs${tfs}\\fsp${(-tfs * GLOW_TITLE_TIGHTEN).toFixed(1)}\\shad0`;
          const words = escapeText(title);
          // Narrower margins than the look's own, which wrapped a title that glowTitleScale had fitted.
          const side = Math.round(width * 0.03);
          return [
            `Dialogue: 2,${times},Social,,${side},${side},0,,{${place}\\1a&HFF&\\3c${glow}\\3a&H20&\\bord${Math.round(tfs * 0.3)}\\blur${Math.round(tfs * 0.16)}}${words}`,
            `Dialogue: 3,${times},Social,,${side},${side},0,,{${place}\\1c${hexToAss(o.colour) ?? '&HFFFFFF&'}\\3c${hexToAss(o.outline) ?? '&H000000&'}\\3a&H00&\\bord${Math.max(2, Math.round(tfs * 0.09))}\\blur0.6}${words}`,
          ].join('\n');
        }
        return (
          `Dialogue: 2,${times},Social,,0,0,0,,{\\q0${emphasis(o)}\\an5\\pos(${cx},${Math.round(at.y * height)})\\fs${fs}${tint(o)}}` +
          escapeText(displayText(o.text))
        );
      }
      return (
        `Dialogue: 2,${times},Overlay,,0,0,0,,{\\q0${placeOverlay(o)}${tint(o)}}` +
        escapeText(applyCase(displayText(o.text), style.case))
      );
    });

  return `${[...header, ...head, ...overlayEvents, ...events].join('\n')}\n`;
}
