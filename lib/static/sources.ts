import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
import { CHROME } from '../browser/chrome';
import { save } from '../storage';
import { saveProductPhoto } from '../social/project';
import { apiKey, keyedFetch } from '../keys';
import { assertPublicUrl, fetchUpload } from '../api/fetchUrl';

/**
 * What a cloned static ad is made from: the reference ad's picture and the
 * product's name, facts and photos, fetched from the links the user gives.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

/**
 * A picture from a link the user gave: the SSRF-safe fetch of upload-by-URL
 * (lib/api/fetchUrl.ts) — public hosts only, redirects re-checked, 15MB at most.
 */
async function download(url: string): Promise<{ data: Buffer; type: string }> {
  const file = await fetchUpload(url, { kind: 'image', maxBytes: 15 * 1024 * 1024 });
  return { data: Buffer.from(await file.arrayBuffer()), type: file.type };
}

/** A Meta Ad Library page on facebook.com itself, so the pattern cannot point Chrome elsewhere. */
function isAdLibrary(link: string): boolean {
  try {
    const u = new URL(link);
    return /^https?:$/.test(u.protocol) && /(^|\.)facebook\.com$/i.test(u.hostname) && /^\/ads\/library/i.test(u.pathname);
  } catch {
    return false;
  }
}

const extOf = (type: string, url: string) => (/png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /\.png(\?|$)/i.test(url) ? 'png' : 'jpg');

/**
 * The reference ad's pictures. A Meta Ad Library link is opened in Chrome (the
 * page is built by script): a single-image ad gives its creative, a carousel
 * every card (in order, the carousel's arrows clicked through so lazy cards
 * load). Any other link is fetched as one image. The first is the one used
 * until another card is picked.
 */
export async function fetchReferenceCards(link: string): Promise<string[]> {
  let urls = [link];
  if (isAdLibrary(link)) {
    const browser = await chromium.launch({ executablePath: CHROME, headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1400, height: 1200 }, locale: 'en-US', userAgent: UA });
      await page.goto(link, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForTimeout(7000);
      const collect = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('img, video')]
            .map((e) => {
              const v = e as HTMLImageElement & HTMLVideoElement;
              const src = v.tagName === 'VIDEO' ? v.poster : v.currentSrc || v.src;
              const w = v.naturalWidth || v.videoWidth || v.clientWidth;
              const h = v.naturalHeight || v.videoHeight || v.clientHeight;
              return { src, area: w * h };
            })
            .filter((x) => x.src && /fbcdn/.test(x.src) && x.area > 200 * 200)
            .map((x) => x.src),
        );
      const seen: string[] = [...(await collect())];
      // A carousel: step through its cards (the "next" arrow) so every card has loaded.
      for (let i = 0; i < 10; i++) {
        const next = page.locator('[aria-label*="Next" i], [aria-label*="next card" i]').first();
        if (!(await next.isVisible().catch(() => false))) break;
        await next.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(800);
        for (const u of await collect()) if (!seen.includes(u)) seen.push(u);
      }
      // One file per picture (the same image comes at several sizes): keyed on its file name.
      const byName = new Map<string, string>();
      for (const u of seen) {
        const name = u.split('?')[0].split('/').pop() ?? u;
        if (!byName.has(name)) byName.set(name, u);
      }
      urls = [...byName.values()].slice(0, 10);
      if (!urls.length) throw new Error('No ad image on that Ad Library page (is the ad still there, or is it a video?).');
    } finally {
      await browser.close();
    }
  }
  const out: string[] = [];
  for (const u of urls) {
    const { data, type } = await download(u).catch(() => ({ data: Buffer.alloc(0), type: '' }));
    if (!data.length || (!/image/.test(type) && !/\.(jpe?g|png|webp)(\?|$)/i.test(u))) continue;
    const digest = createHash('sha256').update(data).digest('hex');
    const saved = (await save({ data, ext: extOf(type, u), key: `static-reference|${digest}` })).url;
    if (!out.includes(saved)) out.push(saved);
  }
  if (!out.length) throw new Error('The reference link is not an image.');
  return out;
}

/** The reference's first picture (see fetchReferenceCards). */
export async function fetchReferenceImage(link: string): Promise<string> {
  return (await fetchReferenceCards(link))[0];
}

/** A page a store let through, or a robot check / block page instead of it. */
const blocked = (html: string) => /captcha|are you a robot|access denied|datadome|px-captcha/i.test(html.slice(0, 30000)) && !/og:image/i.test(html);

/**
 * Whether a Chrome window can be opened here: always on a desktop (Windows,
 * macOS); on Linux only with a display (DISPLAY / WAYLAND_DISPLAY — a server
 * can provide one with xvfb-run). STATIC_HEADED_CHROME=0 turns it off.
 */
function canOpenWindow(): boolean {
  if (process.env.STATIC_HEADED_CHROME === '0') return false;
  if (process.platform === 'win32' || process.platform === 'darwin') return true;
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

async function chromeHtml(url: string, headless: boolean): Promise<string> {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless,
    // Off screen when it is a real window: nobody needs to see it.
    args: ['--disable-blink-features=AutomationControlled', ...(headless ? [] : ['--window-position=-3000,0', '--window-size=1300,900'])],
  });
  try {
    const page = await browser.newPage({ locale: 'en-US', ...(headless ? { userAgent: UA, viewport: { width: 1300, height: 900 } } : {}) });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForTimeout(5000);
    return await page.content();
  } finally {
    await browser.close();
  }
}

/**
 * A page's HTML, trying the cheap way first: a plain request; Chrome without
 * a window; and — only where a window can be opened — a real Chrome window,
 * which passes the robot checks (Etsy's) that turn headless Chrome away.
 */
/**
 * fetch() for a page a person pasted: the address and every redirect must be a
 * public one (lib/api/fetchUrl.ts), so a link cannot reach this computer or the LAN.
 */
async function publicFetch(raw: string, init: RequestInit): Promise<Response> {
  let url = (await assertPublicUrl(raw)).toString();
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(url, { ...init, redirect: 'manual' });
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!to) return res;
    url = (await assertPublicUrl(new URL(to, url).toString())).toString();
  }
  throw new Error('Too many redirects.');
}

async function pageHtml(url: string): Promise<string> {
  // Chrome below opens the page too: the address must be public before anything loads it.
  await assertPublicUrl(url);
  const res = await publicFetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' } }).catch(() => null);
  if (res?.ok) {
    const html = await res.text();
    if (!blocked(html)) return html;
  }
  const headless = await chromeHtml(url, true).catch(() => '');
  if (headless && !blocked(headless)) return headless;
  if (canOpenWindow()) {
    const headed = await chromeHtml(url, false);
    if (!blocked(headed)) return headed;
  }
  const etsy = /etsy\.com/i.test(url);
  throw new Error(
    `The store blocked the page (${res?.status ?? 'no answer'}, a robot check). ` +
      (etsy && !apiKey('ETSY_API_KEY') ? 'Set ETSY_API_KEY (keystring:shared_secret from etsy.com/developers) to read Etsy without a browser, or upload the product photos.' : 'Upload the product photos instead.'),
  );
}

/**
 * An Etsy listing through Etsy's own API (GET /v3/application/listings/{id}
 * with its images), when ETSY_API_KEY is set as "keystring:shared_secret":
 * no browser, so it works on a server without a screen.
 */
async function etsyListing(url: string): Promise<{ title: string; facts: string; images: string[] } | null> {
  const key = apiKey('ETSY_API_KEY');
  const id = url.match(/etsy\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)/i)?.[1];
  if (!key || !id) return null;
  const { res } = await keyedFetch('ETSY_API_KEY', (k, f) => f(`https://openapi.etsy.com/v3/application/listings/${id}?includes=Images`, { headers: { 'x-api-key': k } }));
  if (!res.ok) throw new Error(`Etsy's API refused the listing (${res.status}): ${(await res.text()).slice(0, 160)}`);
  const l = (await res.json()) as { title?: string; description?: string; images?: { url_fullxfull?: string; url_570xN?: string; rank?: number }[] };
  const images = (l.images ?? [])
    .slice()
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
    .map((i) => i.url_fullxfull ?? i.url_570xN ?? '')
    .filter(Boolean);
  const decode = (t: string) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  return { title: decode(l.title ?? ''), facts: decode(l.description ?? ''), images };
}

export interface FetchedProduct {
  url: string;
  title: string;
  facts: string;
  photos: string[];
  /** A personalised product's example personalisation, as the user gave it. */
  example?: string;
}

const textOf = (html: string) =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|h\d|div)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();

/**
 * The Product items in a JSON-LD block: at the top, in a list, or inside a
 * @graph (WooCommerce / Yoast); @type may be a list ("Product", "IndividualProduct").
 */
function productsIn(data: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (v: unknown, depth: number) => {
    if (!v || depth > 4) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    const type = [o['@type']].flat().map(String);
    if (type.some((t) => /Product$/.test(t))) out.push(o);
    if (o['@graph']) walk(o['@graph'], depth + 1);
  };
  walk(data, 0);
  return out;
}

/** JSON-LD images: a URL, a list of them, or ImageObjects ({ url } / { contentUrl }). */
function imagesOf(v: unknown): string[] {
  return [v]
    .flat(2)
    .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as { url?: string; contentUrl?: string }).url ?? (x as { contentUrl?: string }).contentUrl ?? '') : ''))
    .filter((u) => /^(https?:)?\/\//.test(u));
}

/**
 * The product from its page: a Shopify store's product JSON (name,
 * description, every photo) when there is one, else the page's own
 * Open Graph and JSON-LD data. Up to 10 photos, stored like uploaded ones.
 */
export async function fetchProduct(pageUrl: string): Promise<FetchedProduct> {
  const clean = pageUrl.split(/[?#]/)[0].replace(/\/$/, '');
  let title = '';
  let facts = '';
  let images: string[] = [];

  const etsy = await etsyListing(pageUrl);
  const shop = etsy ? null : await publicFetch(`${clean}.json`, { headers: { 'user-agent': UA } }).catch(() => null);
  const json = shop?.ok ? ((await shop.json().catch(() => null)) as { product?: { title: string; body_html: string; vendor?: string; images: { src: string }[]; variants?: { price?: string }[] } } | null) : null;
  if (etsy) {
    ({ title, facts, images } = etsy);
  } else if (json?.product) {
    const p = json.product;
    title = p.title;
    facts = textOf(p.body_html ?? '');
    if (p.variants?.[0]?.price) facts += `\nPrice: ${p.variants[0].price}`;
    images = p.images.map((i) => i.src);
  } else {
    const html = await pageHtml(pageUrl);
    // Up to the quote it was opened with: "Men's jersey" holds the other one.
    const meta = (name: string) => textOf(html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=(["'])(.*?)\\1`, 'is'))?.[2] ?? '');
    title = meta('og:title') || (html.match(/<title>([^<]+)/i)?.[1] ?? '').trim();
    facts = meta('og:description') || meta('description');
    images = [...html.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/gi)].map((m) => m[1]);
    // A store's gallery: zoom images (Etsy's data-src-zoom-image, the common data-zoom-src,
    // WooCommerce's data-large_image — with an underscore).
    images.push(...[...html.matchAll(/data-(?:src-zoom-image|zoom-src|large[-_]image)=["']([^"']+)/gi)].map((m) => m[1]));
    for (const block of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const data = JSON.parse(block[1]);
        for (const item of productsIn(data)) {
          if (item.description) facts = `${facts}\n${textOf(String(item.description))}`.trim();
          if (!title && typeof item.name === 'string') title = item.name;
          images.push(...imagesOf(item.image));
          const offer = [item.offers].flat()[0] as { price?: string | number; priceCurrency?: string } | undefined;
          if (offer?.price) facts += `\nPrice: ${offer.price}${offer.priceCurrency ? ` ${offer.priceCurrency}` : ''}`;
        }
      } catch {
        /* not every block parses */
      }
    }
  }
  images = [...new Set(images.map((u) => (u.startsWith('//') ? `https:${u}` : u)))].slice(0, 10);
  if (!images.length) throw new Error('No product photos found on that page — upload them instead.');
  const photos: string[] = [];
  for (const u of images) {
    try {
      const { data } = await download(u);
      photos.push(await saveProductPhoto(data, u.split('/').pop() ?? 'photo'));
    } catch {
      /* a photo that will not download is skipped */
    }
  }
  if (!photos.length) throw new Error('The product photos would not download — upload them instead.');
  return { url: pageUrl, title: title.trim() || 'Product', facts: facts.slice(0, 4000), photos };
}
