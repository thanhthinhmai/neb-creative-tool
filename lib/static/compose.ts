/**
 * A cloned static ad: a reference ad's concept rebuilt from the product's own
 * photos. The design is data (CompositeSpec) and the picture is HTML: the
 * editor previews it in an iframe and the export screenshots the same HTML
 * in Chrome (lib/static/render.ts), so what is seen is what is saved.
 *
 * Nothing of the product is drawn by an image model: the photos are the
 * product's own, and the words are set as type — always spelled right.
 * Words that do not fit are shrunk by the page itself (FIT_SCRIPT) before
 * anything is shown or rendered, so a long line never runs off the card.
 */

export type Template =
  | 'hero-right'
  | 'hero-left'
  | 'hero-top'
  | 'hero-only'
  | 'grid-4'
  | 'split'
  | 'callouts'
  | 'comparison'
  | 'notes'
  | 'testimonial';
/** A size id: one of SIZES, or "custom:WxH". (Kept as Ratio: the first ones were aspect ratios.) */
export type Ratio = string;
export type FontKind = 'serif' | 'sans' | 'display';

export interface Slot {
  /** Index into the product's photos. */
  photo: number;
  /** Which part of the photo stays in view, 0–100 each way. */
  x: number;
  y: number;
  /** 1 = just covers the slot; more zooms in. */
  zoom: number;
  /**
   * Show the whole photo inside the slot (the rest filled with the same photo
   * blurred) instead of covering it: a square product in a tall slot keeps
   * its edges. Zoom and position do not apply.
   */
  fit?: boolean;
  /** What surrounds a fitted photo: the card's colour (a print on paper, the default) or the photo blurred. */
  fitFill?: 'card' | 'blur';
}

export interface ComparisonRow {
  label: string;
  /** Whether ours / the usual kind has it. */
  us: boolean;
  them: boolean;
}

export interface CompositeSpec {
  template: Template;
  background: { kind: 'blur' | 'solid'; photo: number; color: string };
  /** A panel behind the words and photos (the reference's cream card); off = straight on the background. */
  card: { on: boolean; color: string };
  fonts: { headline: FontKind; body: FontKind };
  colors: { text: string; accent: string; muted: string };
  words: {
    headline: string;
    subhead: string;
    footLeft: string;
    footLeftSub: string;
    footRight: string;
    cta: string;
    /** callouts / notes: one feature per line. */
    bullets: string[];
    /** comparison: the rows, and the two column names. */
    rows: ComparisonRow[];
    usLabel: string;
    themLabel: string;
    /** testimonial: a REAL customer's words and name — never written by the model. */
    quote: string;
    author: string;
  };
  /** Use the brand kit's logo, colours and fonts (BrandKit). */
  useBrand: boolean;
  /** Slot 0 is the hero; the rest are details, in the template's order. */
  slots: Slot[];
}

/** The brand's own look (brands.kit). Fonts are uploaded files. */
export interface BrandKit {
  logoUrl?: string | null;
  colors?: { primary?: string; secondary?: string; text?: string; card?: string };
  fonts?: { headline?: { name: string; url: string } | null; body?: { name: string; url: string } | null };
}

export const TEMPLATES: { id: Template; label: string; slots: number }[] = [
  { id: 'hero-right', label: 'Two details left, hero right', slots: 3 },
  { id: 'hero-left', label: 'Hero left, two details right', slots: 3 },
  { id: 'hero-top', label: 'Hero on top, two details below', slots: 3 },
  { id: 'hero-only', label: 'One big photo', slots: 1 },
  { id: 'grid-4', label: 'Four photos', slots: 4 },
  { id: 'split', label: 'Two photos side by side', slots: 2 },
  { id: 'callouts', label: 'Photo with ticked features', slots: 1 },
  { id: 'comparison', label: 'Us vs the usual (✓/✗ table)', slots: 1 },
  { id: 'notes', label: 'Notes-app list beside a photo', slots: 1 },
  { id: 'testimonial', label: 'A real customer quote under a photo', slots: 1 },
];

export interface SizeDef {
  id: Ratio;
  /** The file's size in pixels. */
  w: number;
  h: number;
  label: string;
  group: 'Meta' | 'Pinterest' | 'Google Display' | 'Custom';
}

/** The four Meta sizes every ad gets unless others are picked. */
export const DEFAULT_SIZES: Ratio[] = ['1:1', '4:5', '9:16', '1.91:1'];

export const SIZES: SizeDef[] = [
  { id: '1:1', w: 1080, h: 1080, label: 'Square · Feed', group: 'Meta' },
  { id: '4:5', w: 1080, h: 1350, label: 'Portrait · Feed', group: 'Meta' },
  { id: '9:16', w: 1080, h: 1920, label: 'Story · Reels', group: 'Meta' },
  { id: '1.91:1', w: 1200, h: 628, label: 'Landscape · Link ad', group: 'Meta' },
  { id: '2:3', w: 1000, h: 1500, label: 'Pin · 2:3', group: 'Pinterest' },
  { id: '300x250', w: 300, h: 250, label: 'Medium rectangle', group: 'Google Display' },
  { id: '336x280', w: 336, h: 280, label: 'Large rectangle', group: 'Google Display' },
  { id: '300x600', w: 300, h: 600, label: 'Half page', group: 'Google Display' },
  { id: '728x90', w: 728, h: 90, label: 'Leaderboard', group: 'Google Display' },
  { id: '320x50', w: 320, h: 50, label: 'Mobile banner', group: 'Google Display' },
  { id: '160x600', w: 160, h: 600, label: 'Skyscraper', group: 'Google Display' },
];

/** A size by id; "custom:WxH" (100–4000 px each way) is made on the fly. Null for anything else. */
export function sizeOf(id: Ratio): SizeDef | null {
  const known = SIZES.find((s) => s.id === id);
  if (known) return known;
  const m = /^custom:(\d{2,4})x(\d{2,4})$/.exec(id);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (w < 100 || h < 100 || w > 4000 || h > 4000) return null;
  return { id, w, h, label: `Custom ${w}×${h}`, group: 'Custom' };
}

/** The sizes an ad renders at: its own pick, else the four Meta ones. Unknown ids are dropped. */
export function sizesFor(picked: string[] | null | undefined): SizeDef[] {
  const ids = picked?.length ? picked : DEFAULT_SIZES;
  const out = ids.map((id) => sizeOf(id)).filter((s): s is SizeDef => Boolean(s));
  return out.length ? out : DEFAULT_SIZES.map((id) => sizeOf(id)!);
}

export type Shape = 'square' | 'portrait' | 'tall' | 'wide' | 'strip' | 'column';

/** How a size is laid out: by its proportions, whatever its pixel size. */
export function shapeOf(size: { w: number; h: number }): Shape {
  const r = size.w / size.h;
  if (r >= 3) return 'strip';
  if (r <= 0.34) return 'column';
  if (r >= 1.5) return 'wide';
  if (r <= 0.62) return 'tall';
  if (r >= 0.9) return 'square';
  return 'portrait';
}

/**
 * The canvas a size is laid out on. The layouts are measured for a 1080-wide
 * picture (1200 for wide), so a size is drawn at that scale and the file is
 * scaled to its real pixels afterwards: a 300×250 banner keeps the same
 * proportions as the 1080 square. Strips and columns are drawn at twice size.
 */
export function canvasOf(size: { w: number; h: number }): { w: number; h: number } {
  const shape = shapeOf(size);
  if (shape === 'strip' || shape === 'column') return { w: size.w * 2, h: size.h * 2 };
  const base = shape === 'wide' ? 1200 : 1080;
  return { w: base, h: Math.round((base * size.h) / size.w) };
}

const FONT: Record<FontKind, string> = {
  serif: "Georgia, 'Times New Roman', serif",
  sans: "'Segoe UI', Arial, sans-serif",
  // Segoe UI Black first: it has Vietnamese (and other accented) letters; Arial Black and Impact do not,
  // so an accented word mixed weights letter by letter.
  display: "'Segoe UI Black', 'Arial Black', Impact, sans-serif",
};

export const DEFAULT_SPEC: CompositeSpec = {
  template: 'hero-right',
  background: { kind: 'blur', photo: 0, color: '#2a1d14' },
  card: { on: true, color: '#f4ecdc' },
  fonts: { headline: 'serif', body: 'serif' },
  colors: { text: '#1f1a15', accent: '#a2442c', muted: '#6b5f52' },
  words: {
    headline: '',
    subhead: '',
    footLeft: '',
    footLeftSub: '',
    footRight: '',
    cta: '',
    bullets: [],
    rows: [],
    usLabel: 'Ours',
    themLabel: 'The usual',
    quote: '',
    author: '',
  },
  useBrand: false,
  slots: [
    { photo: 0, x: 50, y: 55, zoom: 1 },
    { photo: 1, x: 50, y: 50, zoom: 1 },
    { photo: 2, x: 50, y: 50, zoom: 1 },
  ],
};

const HEX = /^#[0-9a-f]{6}$/i;
/** Only real colours: an answer like "#8a7character" falls back to the default. */
const hexOr = <T extends Record<string, string | boolean | number>>(v: T, d: T): T =>
  Object.fromEntries(Object.entries(d).map(([k, dv]) => [k, typeof dv === 'string' && dv.startsWith('#') ? (HEX.test(String(v[k])) ? v[k] : dv) : (v[k] ?? dv)])) as T;

/** A spec as stored, completed with defaults (older or partial answers). */
export function withSpecDefaults(s: Partial<CompositeSpec> | null | undefined): CompositeSpec {
  const d = DEFAULT_SPEC;
  const words = { ...d.words, ...(s?.words ?? {}) };
  return {
    template: TEMPLATES.some((t) => t.id === s?.template) ? s!.template! : d.template,
    background: hexOr({ ...d.background, ...(s?.background ?? {}) }, d.background),
    card: hexOr({ ...d.card, ...(s?.card ?? {}) }, d.card),
    fonts: { ...d.fonts, ...(s?.fonts ?? {}) },
    colors: hexOr({ ...d.colors, ...(s?.colors ?? {}) }, d.colors),
    words: {
      ...words,
      bullets: Array.isArray(words.bullets) ? words.bullets.map(String) : [],
      rows: Array.isArray(words.rows) ? words.rows.map((r) => ({ label: String(r?.label ?? ''), us: Boolean(r?.us), them: Boolean(r?.them) })) : [],
    },
    useBrand: Boolean(s?.useBrand),
    slots: (s?.slots?.length ? s.slots : d.slots).map((x) => ({ ...d.slots[0], ...x, fit: Boolean(x?.fit), fitFill: x?.fitFill === 'blur' ? 'blur' : 'card' })),
  };
}

/** The template a size really uses: a tall story stacks side-by-side layouts, a wide link ad puts them side by side. */
export function templateFor(t: Template, ratio: Ratio): Template {
  const size = sizeOf(ratio);
  const shape = size ? shapeOf(size) : 'square';
  if (shape === 'tall' && (t === 'hero-right' || t === 'hero-left')) return 'hero-top';
  if (shape === 'wide' && t === 'hero-top') return 'hero-right';
  return t;
}

/**
 * The parts of a story (9:16) picture that Reels/Stories cover with their own
 * buttons and caption: roughly the top 14% and the bottom 20%. The card keeps
 * its words and button out of them (and the editor can draw them as guides).
 */
export const STORY_SAFE = { top: 0.13, bottom: 0.18 };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Single-quoted: it sits inside a double-quoted style attribute.
const cssUrl = (u: string) => `url('${u.replace(/'/g, '%27').replace(/"/g, '%22')}')`;

/**
 * Shrinks what does not fit, in the page itself, then marks the page done
 * (window.__fitted) — the export waits for it. Headings to their line limit,
 * one-line footer text to its width, lists to their box.
 */
const FIT_SCRIPT = `<script>
(function(){
  function px(el,p){return parseFloat(getComputedStyle(el)[p])||0}
  function lines(el,max){var fs=px(el,'fontSize');var n=0;while(n++<60&&fs>12&&el.scrollHeight>px(el,'lineHeight')*max+4){fs-=2;el.style.fontSize=fs+'px'}}
  function width(el){var fs=px(el,'fontSize');var n=0;while(n++<60&&fs>9&&el.scrollWidth>el.clientWidth+1){fs-=1;el.style.fontSize=fs+'px'}}
  function box(el){var fs=px(el,'fontSize');var n=0;while(n++<60&&fs>11&&el.scrollHeight>el.clientHeight+1){fs-=1;el.style.fontSize=fs+'px'}}
  function fit(){
    document.querySelectorAll('[data-lines]').forEach(function(el){lines(el,+el.getAttribute('data-lines'))});
    document.querySelectorAll('[data-oneline]').forEach(width);
    document.querySelectorAll('[data-box]').forEach(box);
    window.__fitted=true;
  }
  (document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve()).then(fit);
})();
</script>`;

/**
 * The ad at one size, as a complete HTML document. `src` maps a stored URL
 * (photo, logo, font) to what the page loads (a same-origin path in the
 * editor, a file in the export).
 */
export function composeHtml(spec: CompositeSpec, photos: string[], ratio: Ratio, src: (url: string) => string, kit?: BrandKit | null): string {
  const size = sizeOf(ratio) ?? sizeOf('1:1')!;
  const shape = shapeOf(size);
  if (shape === 'strip' || shape === 'column') return bannerHtml(spec, photos, size, src, kit);
  const { w, h } = canvasOf(size);
  const square = shape === 'square';
  const tall = shape === 'tall';
  const wide = shape === 'wide';
  const t = templateFor(spec.template, ratio);
  const brand = spec.useBrand && kit ? kit : null;
  const colors = {
    text: brand?.colors?.text && HEX.test(brand.colors.text) ? brand.colors.text : spec.colors.text,
    accent: brand?.colors?.primary && HEX.test(brand.colors.primary) ? brand.colors.primary : spec.colors.accent,
    muted: brand?.colors?.secondary && HEX.test(brand.colors.secondary) ? brand.colors.secondary : spec.colors.muted,
    card: brand?.colors?.card && HEX.test(brand.colors.card) ? brand.colors.card : spec.card.color,
  };
  const headFont = brand?.fonts?.headline ? `'BrandHeadline', ${FONT[spec.fonts.headline]}` : FONT[spec.fonts.headline];
  const bodyFont = brand?.fonts?.body ? `'BrandBody', ${FONT[spec.fonts.body]}` : FONT[spec.fonts.body];
  const fontFaces = [
    brand?.fonts?.headline ? `@font-face{font-family:'BrandHeadline';src:url('${src(brand.fonts.headline.url)}')}` : '',
    brand?.fonts?.body ? `@font-face{font-family:'BrandBody';src:url('${src(brand.fonts.body.url)}')}` : '',
  ].join('');
  const italic = spec.fonts.body === 'serif' && !brand?.fonts?.body ? 'italic' : 'normal';

  const photo = (i: number) => photos[Math.min(Math.max(0, i), photos.length - 1)] ?? '';
  const slot = (i: number) => {
    const s = spec.slots[i] ?? spec.slots[0] ?? DEFAULT_SPEC.slots[0];
    const zoom = Math.max(1, s.zoom || 1);
    if (s.fit) {
      const bgImg = cssUrl(src(photo(s.photo)));
      const fill = s.fitFill === 'blur' ? `<div class="im fill" style="background-image:${bgImg}"></div>` : '<div class="im mat"></div>';
      return `<div class="ph">${fill}<div class="im whole" style="background-image:${bgImg}"></div></div>`;
    }
    // A covering layer scaled about the kept point: zoom never leaves the slot's edges bare
    // ("auto N%" sized by height left wide slots with gaps at the sides).
    return `<div class="ph"><div class="im" style="background-image:${cssUrl(src(photo(s.photo)))};background-position:${s.x}% ${s.y}%;${zoom > 1.001 ? `transform:scale(${zoom.toFixed(2)});transform-origin:${s.x}% ${s.y}%;` : ''}"></div></div>`;
  };

  const k = wide ? 0.62 : square ? 0.82 : tall ? 1.08 : 1;
  const inset = wide ? 36 : square ? 56 : tall ? 80 : 76;
  const vInset = wide ? 30 : square ? 46 : tall ? 150 : 90;
  // A story keeps its words out of what the platform covers (STORY_SAFE).
  const vTop = tall ? Math.round(h * STORY_SAFE.top) : vInset;
  const vBottom = tall ? Math.round(h * STORY_SAFE.bottom) : vInset;
  const pad = wide ? 26 : square ? 40 : tall ? 64 : 56;
  const wd = spec.words;
  const bullets = wd.bullets.map((b) => b.trim()).filter(Boolean).slice(0, 5);
  const rows = wd.rows.filter((r) => r.label.trim()).slice(0, 5);
  const side = wide || (!tall && !square);

  let main: string;
  switch (t) {
    case 'hero-only':
      main = `<div class="grid one">${slot(0)}</div>`;
      break;
    case 'split':
      main = `<div class="grid split">${slot(0)}${slot(1)}</div>`;
      break;
    case 'grid-4':
      main = wide ? `<div class="grid row4">${slot(0)}${slot(1)}${slot(2)}${slot(3)}</div>` : `<div class="grid four">${slot(0)}${slot(1)}${slot(2)}${slot(3)}</div>`;
      break;
    case 'hero-top':
      main = `<div class="grid top"><div class="hero">${slot(0)}</div>${slot(1)}${slot(2)}</div>`;
      break;
    case 'hero-left':
      main = `<div class="grid left"><div class="hero">${slot(0)}</div><div class="col">${slot(1)}${slot(2)}</div></div>`;
      break;
    case 'callouts':
      main = `<div class="grid ${side ? 'pair' : 'stack'}"><div class="hero">${slot(0)}</div><ul class="ticks" data-box>${bullets.map((b) => `<li><span class="tick">✓</span>${esc(b)}</li>`).join('')}</ul></div>`;
      break;
    case 'comparison':
      main = `<div class="grid ${wide ? 'pair' : 'stack'}"><div class="hero">${slot(0)}</div><div class="table" data-box><div class="tr th"><span></span><span>${esc(wd.usLabel)}</span><span>${esc(wd.themLabel)}</span></div>${rows
        .map((r) => `<div class="tr"><span>${esc(r.label)}</span><span class="${r.us ? 'yes' : 'no'}">${r.us ? '✓' : '✗'}</span><span class="${r.them ? 'yes' : 'no'}">${r.them ? '✓' : '✗'}</span></div>`)
        .join('')}</div></div>`;
      break;
    case 'notes':
      main = `<div class="grid ${side || square ? 'pair' : 'stackr'}"><div class="notes" data-box><div class="nhead">Notes</div><div class="ntitle">${esc(wd.subhead || wd.headline)}</div>${bullets
        .map((b) => `<div class="nline"><span class="nbox">✓</span>${esc(b)}</div>`)
        .join('')}</div><div class="hero">${slot(0)}</div></div>`;
      break;
    case 'testimonial':
      main = `<div class="grid stack"><div class="hero">${slot(0)}</div>${
        wd.quote.trim() ? `<div class="quote" data-box><p>&ldquo;${esc(wd.quote)}&rdquo;</p>${wd.author.trim() ? `<span>— ${esc(wd.author)}</span>` : ''}</div>` : ''
      }</div>`;
      break;
    default:
      main = `<div class="grid right"><div class="col">${slot(1)}${slot(2)}</div><div class="hero">${slot(0)}</div></div>`;
  }

  const bg = spec.background.kind === 'blur' ? `<div class="bg" style="background-image:${cssUrl(src(photo(spec.background.photo)))}"></div>` : '';
  const onCard = spec.card.on;
  const logo = brand?.logoUrl ? `<img class="logo" src="${src(brand.logoUrl)}" alt="">` : '';
  const showRule = (wd.headline.trim() || wd.subhead.trim()) && t !== 'notes';
  const headLines = wide ? 2 : tall ? 3 : 2;
  const header = [
    wd.headline.trim() && t !== 'notes' ? `<h1 data-lines="${headLines}">${esc(wd.headline)}</h1>` : '',
    wd.subhead.trim() && t !== 'notes' ? `<h2 data-lines="${wide ? 1 : 2}">${esc(wd.subhead)}</h2>` : '',
    showRule ? '<div class="rule"></div>' : t === 'notes' ? '' : '<div class="gap"></div>',
  ].join('\n');
  const cta = wd.cta.trim() ? `<div class="cta" data-oneline>${esc(wd.cta)}</div>` : '';
  const foot = `<div class="foot"><div>${logo}${wd.footLeft.trim() ? `<div class="site" data-oneline>${esc(wd.footLeft)}</div>` : ''}${wd.footLeftSub.trim() ? `<div class="tag" data-oneline>${esc(wd.footLeftSub)}</div>` : ''}</div>${wd.footRight.trim() ? `<div class="spec" data-oneline>${esc(wd.footRight)}</div>` : ''}</div>`;
  let body: string;
  if (wide) {
    const besides: Partial<Record<Template, string>> = {
      'hero-right': `<div class="grid split">${slot(1)}${slot(2)}</div>`,
      'hero-left': `<div class="grid split">${slot(1)}${slot(2)}</div>`,
      'hero-top': `<div class="grid split">${slot(1)}${slot(2)}</div>`,
      'grid-4': `<div class="grid row3">${slot(1)}${slot(2)}${slot(3)}</div>`,
      split: `<div class="grid one">${slot(1)}</div>`,
      callouts: `<ul class="ticks" data-box>${bullets.map((b) => `<li><span class="tick">✓</span>${esc(b)}</li>`).join('')}</ul>`,
      comparison: `<div class="table" data-box><div class="tr th"><span></span><span>${esc(wd.usLabel)}</span><span>${esc(wd.themLabel)}</span></div>${rows
        .map((r) => `<div class="tr"><span>${esc(r.label)}</span><span class="${r.us ? 'yes' : 'no'}">${r.us ? '✓' : '✗'}</span><span class="${r.them ? 'yes' : 'no'}">${r.them ? '✓' : '✗'}</span></div>`)
        .join('')}</div>`,
      notes: `<div class="notes" data-box><div class="nhead">Notes</div><div class="ntitle">${esc(wd.subhead || wd.headline)}</div>${bullets.map((b) => `<div class="nline"><span class="nbox">✓</span>${esc(b)}</div>`).join('')}</div>`,
      testimonial: wd.quote.trim() ? `<div class="quote" data-box><p>&ldquo;${esc(wd.quote)}&rdquo;</p>${wd.author.trim() ? `<span>— ${esc(wd.author)}</span>` : ''}</div>` : '',
    };
    body = `<div class="wl">${header}${besides[t] ?? '<div class="grid"></div>'}${cta}${foot}</div><div class="wr">${slot(0)}</div>`;
  } else {
    body = `${header}\n${main}\n${cta}\n${foot}`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><style>
${fontFaces}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${w}px;height:${h}px;overflow:hidden;background:${spec.background.color}}
.bg{position:absolute;inset:-40px;background-size:cover;background-position:center;filter:blur(22px) brightness(.72) saturate(1.1)}
.card{position:absolute;left:${inset}px;right:${inset}px;top:${vTop}px;bottom:${vBottom}px;${onCard ? `background:${colors.card};border-radius:6px;box-shadow:0 30px 80px rgba(0,0,0,.45);` : ''}padding:${pad}px ${wide ? 30 : square ? 40 : 48}px 0;display:flex;flex-direction:column;overflow:hidden}
h1{font-family:${headFont};font-weight:700;font-size:${Math.round(90 * k)}px;line-height:1.04;color:${colors.text};text-align:center;letter-spacing:-1px;overflow:hidden${onCard ? '' : ';text-shadow:0 3px 18px rgba(0,0,0,.5)'}}
h2{font-family:${bodyFont};font-style:${italic};font-weight:400;font-size:${Math.round(56 * k)}px;line-height:1.15;color:${colors.accent};text-align:center;margin-top:${Math.round(10 * k)}px;overflow:hidden}
.rule{flex:none;width:${Math.round(230 * k)}px;height:2px;background:${colors.muted};opacity:.45;margin:${Math.round(26 * k)}px auto ${Math.round(30 * k)}px}
.gap{height:${Math.round(22 * k)}px;flex:none}
.grid{flex:1;min-height:0;display:grid;gap:${wide ? 10 : 14}px}
.grid.right{grid-template-columns:${wide ? '1fr 1.6fr' : square ? '260px 1fr' : '300px 1fr'}}
.grid.left{grid-template-columns:${wide ? '1.6fr 1fr' : square ? '1fr 260px' : '1fr 300px'}}
.grid.top{grid-template-columns:1fr 1fr;grid-template-rows:1.5fr 1fr}
.grid.top .hero{grid-column:1/3}
.grid.split{grid-template-columns:1fr 1fr}
.grid.four{grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr}
.grid.row4{grid-template-columns:repeat(4,1fr)}
.grid.pair{grid-template-columns:1.15fr 1fr;align-items:stretch}
.grid.stack{grid-template-rows:minmax(0,1fr) auto}
.grid.stackr{grid-template-rows:auto minmax(0,1fr)}
.grid.stackr .notes{align-self:start}
.col{display:grid;grid-template-rows:1fr 1fr;gap:${wide ? 10 : 14}px;min-height:0}
.hero{display:grid;min-height:0}
.ph{position:relative;overflow:hidden;border-radius:2px;min-height:0;min-width:0}
.im{position:absolute;inset:0;background-size:cover;background-repeat:no-repeat}
.im.fill{background-position:center;filter:blur(18px) brightness(.8);transform:scale(1.15)}
.im.whole{background-size:contain;background-position:center}
.im.mat{background:${colors.card};box-shadow:inset 0 0 0 9999px rgba(0,0,0,.035)}
.ticks{list-style:none;display:flex;flex-direction:column;justify-content:center;gap:${Math.round(18 * k)}px;font-family:${FONT.sans};font-weight:600;font-size:${Math.round(34 * k)}px;color:${colors.text};min-height:0;overflow:hidden;padding:${Math.round(12 * k)}px 0}
.ticks li{display:flex;align-items:center;gap:${Math.round(14 * k)}px;line-height:1.2}
.tick{flex:none;display:grid;place-items:center;width:1.4em;height:1.4em;border-radius:50%;background:${colors.accent};color:#fff;font-size:.75em}
.table{font-family:${FONT.sans};font-size:${Math.round(30 * k)}px;color:${colors.text};overflow:hidden;margin-top:${Math.round(10 * k)}px}
.tr{display:grid;grid-template-columns:1fr 5.2em 5.2em;align-items:center;padding:${Math.round(12 * k)}px 4px;border-bottom:1px solid ${colors.muted}44}
.tr span:not(:first-child){text-align:center;font-weight:800}
.th{font-size:.72em;letter-spacing:2px;text-transform:uppercase;color:${colors.muted};border-bottom-width:2px}
.th span:nth-child(2){color:${colors.accent}}
.yes{color:${colors.accent}}.no{color:${colors.muted};opacity:.7}
.notes{align-self:center;max-height:100%;background:#fffef8;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.12);padding:${Math.round(24 * k)}px ${Math.round(26 * k)}px;font-family:-apple-system,'Segoe UI',Arial,sans-serif;font-size:${Math.round(30 * k)}px;color:#1c1c1e;min-height:0;overflow:hidden}
.nhead{color:#e0a800;font-weight:600;font-size:.8em;margin-bottom:.5em}
.ntitle{font-weight:800;font-size:1.25em;line-height:1.15;margin-bottom:.6em}
.nline{display:flex;gap:.5em;align-items:flex-start;line-height:1.3;margin:.35em 0}
.nbox{flex:none;color:#e0a800;font-weight:800}
.quote{padding:${Math.round(24 * k)}px ${Math.round(10 * k)}px 0;text-align:center;font-family:${bodyFont};color:${colors.text};font-size:${Math.round(40 * k)}px;overflow:hidden}
.quote p{font-style:${italic};line-height:1.25}
.quote span{display:block;margin-top:.6em;font-family:${FONT.sans};font-size:.55em;letter-spacing:2px;text-transform:uppercase;color:${colors.muted}}
.cta{flex:none;align-self:center;margin-top:${Math.round(24 * k)}px;background:${colors.accent};color:#fff;font-family:${FONT.sans};font-weight:700;font-size:${Math.round(30 * k)}px;padding:${Math.round(16 * k)}px ${Math.round(44 * k)}px;border-radius:999px;white-space:nowrap}
.foot{flex:none;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;padding:${Math.round(26 * k)}px 0 ${wide ? 18 : square ? 22 : tall ? 40 : 30}px}
.foot>div{min-width:0}
.logo{display:block;height:${Math.round(40 * k)}px;max-width:220px;object-fit:contain;object-position:left;margin-bottom:6px}
.site{font-family:${FONT.sans};font-weight:700;font-size:${Math.round(17 * Math.max(k, 0.8))}px;letter-spacing:3px;color:${colors.text};white-space:nowrap;overflow:hidden}
.tag{white-space:nowrap;overflow:hidden;font-family:${bodyFont};font-style:${italic};font-size:${Math.round(21 * Math.max(k, 0.8))}px;color:${colors.text};opacity:.85;margin-top:8px}
.spec{white-space:nowrap;overflow:hidden;max-width:55%;font-family:${FONT.sans};font-size:${Math.round(14.5 * Math.max(k, 0.8))}px;letter-spacing:2px;color:${colors.muted};text-align:right}
${wide ? `.card{flex-direction:row;gap:26px;padding:${pad}px}
.wl{flex:1;min-width:0;display:flex;flex-direction:column}
.wr{flex:none;height:100%;aspect-ratio:1/1;display:grid}
.wl .grid{margin-bottom:14px}
.wl .site{font-size:16px}.wl .tag{font-size:19px}.wl .spec{font-size:13.5px}
.wl>.notes,.wl>.quote,.wl>.ticks,.wl>.table{margin:auto 0}
.grid.row3{grid-template-columns:repeat(3,1fr)}
.foot{padding-bottom:6px;padding-top:8px}.wl .tag{margin-top:6px}` : ''}
${tall ? '.foot{flex-direction:column;align-items:flex-start;gap:12px}.spec{text-align:left;max-width:100%}' : ''}
</style></head><body>${bg}<div class="card">
${body}
</div>${FIT_SCRIPT}</body></html>`;
}

/**
 * A strip (728×90, 320×50) or column (160×600) banner: too thin for a
 * card, so one photo, the headline and the button, side by side or stacked,
 * in the design's colours and fonts.
 */
function bannerHtml(spec: CompositeSpec, photos: string[], size: SizeDef, src: (url: string) => string, kit?: BrandKit | null): string {
  const { w, h } = canvasOf(size);
  const column = shapeOf(size) === 'column';
  const brand = spec.useBrand && kit ? kit : null;
  const text = brand?.colors?.text && HEX.test(brand.colors.text) ? brand.colors.text : spec.colors.text;
  const accent = brand?.colors?.primary && HEX.test(brand.colors.primary) ? brand.colors.primary : spec.colors.accent;
  const card = brand?.colors?.card && HEX.test(brand.colors.card) ? brand.colors.card : spec.card.on ? spec.card.color : spec.background.color;
  const headFont = brand?.fonts?.headline ? `'BrandHeadline', ${FONT[spec.fonts.headline]}` : FONT[spec.fonts.headline];
  const face = brand?.fonts?.headline ? `@font-face{font-family:'BrandHeadline';src:url('${src(brand.fonts.headline.url)}')}` : '';
  const hero = spec.slots[0] ?? DEFAULT_SPEC.slots[0];
  const photo = photos[Math.min(Math.max(0, hero.photo), photos.length - 1)] ?? '';
  const headline = spec.words.headline.trim() || spec.words.subhead.trim();
  const cta = spec.words.cta.trim();
  const u = column ? w / 100 : h / 100; // 1% of the short side
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${face}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:${w}px;height:${h}px;overflow:hidden;background:${card}}
body{display:flex;flex-direction:${column ? 'column' : 'row'};align-items:center;gap:${Math.round(6 * u)}px;padding:${Math.round(6 * u)}px}
.ph{flex:none;${column ? `width:100%;aspect-ratio:1/1` : `height:100%;aspect-ratio:1/1`};background-image:${cssUrl(src(photo))};background-size:cover;background-position:${hero.x}% ${hero.y}%;border-radius:${Math.round(3 * u)}px}
h1{${column ? 'flex:none;width:100%;margin-block:auto;text-align:center;' : 'flex:1;min-width:0;'}min-height:0;font-family:${headFont};font-weight:700;color:${text};line-height:1.08;font-size:${Math.round((column ? 15 : 30) * u)}px;overflow:hidden}
.cta{flex:none;background:${accent};color:#fff;font-family:${FONT.sans};font-weight:700;font-size:${Math.round((column ? 9 : 22) * u)}px;padding:${Math.round((column ? 5 : 12) * u)}px ${Math.round((column ? 8 : 22) * u)}px;border-radius:999px;white-space:nowrap}
</style></head><body><div class="ph"></div>${headline ? `<h1 data-lines="${column ? 7 : 2}">${esc(headline)}</h1>` : '<div style="flex:1"></div>'}${cta ? `<div class="cta" data-oneline>${esc(cta)}</div>` : ''}${FIT_SCRIPT}</body></html>`;
}
