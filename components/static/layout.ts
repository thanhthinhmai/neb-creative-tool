/**
 * A static ad's layout and how it is drawn: the picture cover-cropped to the
 * size, then the words set by code on a canvas. The same function draws the
 * preview and the exported PNG, so what is seen is what is saved.
 *
 * The words are never drawn by the image model: it misspells ("SERIVNG",
 * a team name on the wrong side) and cannot be edited afterwards.
 */

export type Preset = 'top' | 'card' | 'badge' | 'callouts';
export type Ratio = '1:1' | '4:5' | '9:16' | '1.91:1';

export interface StaticLayout {
  preset: Preset;
  headline: string;
  sub: string;
  badge: string;
  cta: string;
  /** Feature callouts (the 'callouts' preset), one per line. */
  bullets: string[];
  accent: string;
  font: string;
  /** Which part of the picture stays in a crop: 0 = its top, 1 = its bottom. */
  focusY: number;
  /** Words larger or smaller than the preset's size. */
  textScale: number;
}

export const RATIOS: { id: Ratio; label: string; w: number; h: number; use: string }[] = [
  { id: '1:1', label: 'Square', w: 1080, h: 1080, use: 'Feed' },
  { id: '4:5', label: 'Portrait', w: 1080, h: 1350, use: 'Feed (most space)' },
  { id: '9:16', label: 'Story', w: 1080, h: 1920, use: 'Stories · Reels' },
  { id: '1.91:1', label: 'Landscape', w: 1200, h: 628, use: 'Link ads' },
];

export const PRESETS: { id: Preset; label: string; detail: string }[] = [
  { id: 'top', label: 'Headline on top', detail: 'Big words over the top of the picture, button below' },
  { id: 'card', label: 'Bottom card', detail: 'A white card under the picture with the words and button' },
  { id: 'badge', label: 'Badge', detail: 'A round badge in the corner, the headline at the bottom' },
  { id: 'callouts', label: 'Feature callouts', detail: 'The headline and up to four ticked features' },
];

/** System fonts: on every Windows and Mac machine, so preview and export match without loading anything. */
export const FONTS = ['Arial Black', 'Impact', 'Segoe UI', 'Georgia', 'Trebuchet MS', 'Verdana'];

export const DEFAULT_LAYOUT: StaticLayout = {
  preset: 'top',
  headline: '',
  sub: '',
  badge: '',
  cta: 'Shop now',
  bullets: [],
  accent: '#e11d48',
  font: 'Arial Black',
  focusY: 0.35,
  textScale: 1,
};

export function withDefaults(l: Partial<StaticLayout> | null | undefined): StaticLayout {
  return { ...DEFAULT_LAYOUT, ...(l ?? {}), bullets: Array.isArray(l?.bullets) ? l!.bullets : [] };
}

/** Lines of `text` that fit `max` px, at the context's current font. */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > max && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    if (line) out.push(line);
  }
  return out;
}

/** The largest size (down from `size`) at which `text` fits `max` px in at most `lines` lines. */
function fit(ctx: CanvasRenderingContext2D, text: string, font: string, weight: string, size: number, max: number, lines: number): { size: number; lines: string[] } {
  let s = size;
  for (; s > 18; s -= 2) {
    ctx.font = `${weight} ${s}px "${font}"`;
    const l = wrap(ctx, text, max);
    if (l.length <= lines) return { size: s, lines: l };
  }
  ctx.font = `${weight} ${s}px "${font}"`;
  return { size: s, lines: wrap(ctx, text, max).slice(0, lines) };
}

/** The line under the headline: shrunk to fit its lines rather than cut short. */
function subFit(ctx: CanvasRenderingContext2D, text: string, size: number, max: number, lines: number): { size: number; lines: string[] } {
  if (!text.trim()) return { size, lines: [] };
  return fit(ctx, text, 'Segoe UI', '600', size, max, lines);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** A filled pill button with centred words; returns its height. */
function button(ctx: CanvasRenderingContext2D, text: string, cx: number, y: number, W: number, l: StaticLayout): number {
  if (!text.trim()) return 0;
  const size = Math.round(W * 0.042 * l.textScale);
  ctx.font = `700 ${size}px "Segoe UI", Arial, sans-serif`;
  const w = ctx.measureText(text).width + size * 2.2;
  const h = size * 2.1;
  ctx.fillStyle = l.accent;
  roundRect(ctx, cx - w / 2, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = readableOn(l.accent);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, y + h / 2 + 1);
  return h;
}

/** White or near-black, whichever reads on `hex`. */
export function readableOn(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return '#ffffff';
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#111111' : '#ffffff';
}

/** Words on the picture: white with a soft dark shadow, so they read on any part of it. */
function shadowed(ctx: CanvasRenderingContext2D, on: boolean) {
  ctx.shadowColor = on ? 'rgba(0,0,0,0.55)' : 'transparent';
  ctx.shadowBlur = on ? 18 : 0;
  ctx.shadowOffsetY = on ? 3 : 0;
}

function gradient(ctx: CanvasRenderingContext2D, W: number, y0: number, y1: number, fromTop: boolean) {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(fromTop ? 0 : 1, 'rgba(0,0,0,0.62)');
  g.addColorStop(fromTop ? 1 : 0, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, y0, W, y1 - y0);
}

/** The picture, cover-cropped into W×H with `focusY` kept in view. */
function picture(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, W: number, H: number, focusY: number) {
  const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  // The overflow (h ≥ H) is cut from below and above in the ratio focusY : 1 − focusY.
  const dx = x + (W - w) / 2;
  const dy = y + (H - h) * Math.min(1, Math.max(0, focusY));
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, W, H);
  ctx.clip();
  ctx.drawImage(img, dx, dy, w, h);
  ctx.restore();
}

export function drawAd(ctx: CanvasRenderingContext2D, img: HTMLImageElement, l: StaticLayout, W: number, H: number) {
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  shadowed(ctx, false);
  // Sizes follow the short side: a wide link ad (1200×628) gets words for its height, not its width.
  const S = Math.min(W, H);
  const pad = S * 0.07;
  const max = W - pad * 2;
  // A square has no height to spare: a smaller headline, two lines at most.
  const square = H / W < 1.3;
  const hSize = W * (square ? 0.078 : 0.095) * l.textScale;
  const headLines = square ? 2 : 3;
  // A story (9:16): Reels/Stories cover about the top 14% and the bottom 20% with their own
  // buttons and caption, so the words and the button stay out of them (lib/static/compose.ts STORY_SAFE).
  const story = H / W >= 1.7;
  const topPad = story ? H * 0.13 : pad * 0.9;
  const bottomPad = story ? H * 0.18 : pad;
  const ctaTop = H - bottomPad - S * 0.09 * l.textScale;
  const sSize = S * 0.04 * l.textScale;

  if (l.preset === 'card') {
    // The picture above, a white card below just tall enough for the words and the button.
    const head = fit(ctx, l.headline, l.font, '900', hSize * (square ? 0.95 : 0.82), max, 2);
    const sub = subFit(ctx, l.sub, sSize, max, 2);
    const btnH = l.cta.trim() ? S * 0.042 * l.textScale * 2.1 : 0;
    const contentH = head.lines.length * head.size * 1.12 + sub.lines.length * sub.size * 1.3 + (btnH ? sSize * 0.9 + btnH : 0);
    const cardH = contentH + pad * 1.5 + (bottomPad - pad);
    picture(ctx, img, 0, 0, W, H - cardH + S * 0.04, l.focusY);
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, 0, H - cardH, W, cardH + S * 0.05, S * 0.05);
    ctx.fill();
    let y = H - cardH + pad * 0.75;
    ctx.fillStyle = '#111111';
    ctx.font = `900 ${head.size}px "${l.font}"`;
    for (const line of head.lines) {
      y += head.size;
      ctx.fillText(line, W / 2, y);
      y += head.size * 0.12;
    }
    ctx.font = `500 ${sub.size}px "Segoe UI", Arial, sans-serif`;
    ctx.fillStyle = '#555555';
    for (const line of sub.lines) {
      y += sub.size * 1.3;
      ctx.fillText(line, W / 2, y);
    }
    button(ctx, l.cta, W / 2, y + sSize * 0.9, S, l);
    if (l.badge.trim()) badgePill(ctx, l, pad, pad, S);
    return;
  }

  picture(ctx, img, 0, 0, W, H, l.focusY);

  if (l.preset === 'top' || l.preset === 'callouts') {
    gradient(ctx, W, 0, H * 0.42 + (topPad - pad * 0.9), true);
    let y = topPad;
    const head = fit(ctx, l.headline, l.font, '900', hSize, max, headLines);
    ctx.fillStyle = '#ffffff';
    shadowed(ctx, true);
    ctx.font = `900 ${head.size}px "${l.font}"`;
    for (const line of head.lines) {
      y += head.size;
      ctx.fillText(line, W / 2, y);
      y += head.size * 0.1;
    }
    // The callouts need the room on a square: its line under the headline gives way.
    if (!(square && l.preset === 'callouts')) {
      const sub = subFit(ctx, l.sub, sSize, max, 2);
      ctx.font = `600 ${sub.size}px "Segoe UI", Arial, sans-serif`;
      for (const line of sub.lines) {
        y += sub.size * 1.3;
        ctx.fillText(line, W / 2, y);
      }
    }
    shadowed(ctx, false);
    gradient(ctx, W, H * 0.8, H, false);
    if (l.preset === 'callouts') callouts(ctx, l, S, pad, y + pad * 0.6, ctaTop - pad * 0.5);
    button(ctx, l.cta, W / 2, ctaTop, S, l);
    // Low in the right corner, above the button: clear of the face and the headline.
    if (l.badge.trim() && l.preset === 'top') {
      const r = S * 0.105 * l.textScale;
      roundBadge(ctx, l, W - pad - r * 0.9, ctaTop - r - pad * 0.4, S);
    }
    return;
  }

  // badge: a round badge high in a corner, the headline and button at the bottom.
  gradient(ctx, W, H * 0.55, H, false);
  if (l.badge.trim()) roundBadge(ctx, l, pad + S * 0.11, (story ? topPad : pad) + S * 0.11, S);
  const head = fit(ctx, l.headline, l.font, '900', hSize, max, headLines);
  const ctaH = l.cta.trim() ? S * 0.09 * l.textScale + pad * 0.5 : 0;
  const sub = subFit(ctx, l.sub, sSize, max, 2);
  const subLines = sub.lines;
  let y = H - bottomPad - ctaH - subLines.length * sub.size * 1.3 - head.lines.length * head.size * 1.1;
  ctx.fillStyle = '#ffffff';
  shadowed(ctx, true);
  ctx.font = `900 ${head.size}px "${l.font}"`;
  for (const line of head.lines) {
    y += head.size;
    ctx.fillText(line, W / 2, y);
    y += head.size * 0.1;
  }
  ctx.font = `600 ${sub.size}px "Segoe UI", Arial, sans-serif`;
  for (const line of subLines) {
    y += sub.size * 1.3;
    ctx.fillText(line, W / 2, y);
  }
  shadowed(ctx, false);
  button(ctx, l.cta, W / 2, ctaTop, S, l);
}

function roundBadge(ctx: CanvasRenderingContext2D, l: StaticLayout, cx: number, cy: number, W: number) {
  const r = W * 0.105 * l.textScale;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.18);
  ctx.fillStyle = l.accent;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = r * 0.06;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = readableOn(l.accent);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const t = fit(ctx, l.badge, l.font, '900', r * 0.5, r * 1.5, 3);
  ctx.font = `900 ${t.size}px "${l.font}"`;
  t.lines.forEach((line, i) => ctx.fillText(line, 0, (i - (t.lines.length - 1) / 2) * t.size * 1.05));
  ctx.restore();
  ctx.textBaseline = 'alphabetic';
}

function badgePill(ctx: CanvasRenderingContext2D, l: StaticLayout, x: number, y: number, W: number) {
  const size = W * 0.034 * l.textScale;
  ctx.font = `800 ${size}px "Segoe UI", Arial, sans-serif`;
  const w = ctx.measureText(l.badge).width + size * 1.6;
  const h = size * 2;
  ctx.fillStyle = l.accent;
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = readableOn(l.accent);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(l.badge, x + size * 0.8, y + h / 2 + 1);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
}

/** Up to four ticked features, stacked in the room between `top` and `bottom` (sized down to fit it). */
function callouts(ctx: CanvasRenderingContext2D, l: StaticLayout, W: number, pad: number, top: number, bottom: number) {
  const items = l.bullets.map((b) => b.trim()).filter(Boolean).slice(0, 4);
  if (!items.length) return;
  const room = Math.max(0, bottom - top);
  const size = Math.min(W * 0.038 * l.textScale, room / (items.length * 2.8));
  const h = size * 2.2;
  const gap = size * 0.6;
  // Low in their room, nearer the button than the headline: the picture's middle stays clear.
  let y = bottom - (h + gap) * items.length + gap;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const item of items) {
    ctx.font = `700 ${size}px "Segoe UI", Arial, sans-serif`;
    const text = wrap(ctx, item, W * 0.62)[0] ?? item;
    const w = ctx.measureText(text).width + h + size * 1.2;
    ctx.fillStyle = 'rgba(17,17,17,0.72)';
    roundRect(ctx, pad, y, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = l.accent;
    ctx.beginPath();
    ctx.arc(pad + h / 2, y + h / 2, h * 0.32, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = readableOn(l.accent);
    ctx.font = `900 ${size * 0.8}px "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('✓', pad + h / 2, y + h / 2 + 1);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${size}px "Segoe UI", Arial, sans-serif`;
    ctx.fillText(text, pad + h + size * 0.3, y + h / 2 + 1);
    y += h + gap;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
}
