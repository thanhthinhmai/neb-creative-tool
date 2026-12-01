import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { staticAds } from '../db/schema';
import { imageBlock, isMock, structured } from '../social/analyze';
import { brandKit } from './brand';
import { DEFAULT_SPEC, sizesFor, TEMPLATES, withSpecDefaults, type CompositeSpec } from './compose';
import { writeIn } from './language';
import { checkStaticAd } from './qc';
import { renderComposite } from './render';
import { replaceExports } from './versions';
import { fetchProduct, fetchReferenceCards, type FetchedProduct } from './sources';
import { checkTemplateFit } from '../templateFit';
import { emitStaticEvent } from '../webhooks/events';

/**
 * Clone a static ad: the reference ad's concept — layout, type, colours, the
 * job of each line of words — rebuilt from OUR product's own photos and true
 * facts. Claude reads the reference and the photos and returns the design
 * (CompositeSpec); the picture is composed as HTML and rendered by Chrome.
 */

const Hex = z.string().describe('A colour as #rrggbb.');
const SpecModel = z.object({
  template: z.enum(TEMPLATES.map((t) => t.id) as [string, ...string[]]),
  backgroundKind: z.enum(['blur', 'solid']).describe('blur = a blurred product photo behind everything (as many references do); solid = a flat colour.'),
  backgroundPhoto: z.number().int().describe('Our photo to blur behind (an atmospheric one), when backgroundKind is blur.'),
  backgroundColor: Hex,
  cardOn: z.boolean().describe('Whether the reference has a panel/card behind its words and photos.'),
  cardColor: Hex,
  headlineFont: z.enum(['serif', 'sans', 'display']),
  bodyFont: z.enum(['serif', 'sans', 'display']),
  textColor: Hex,
  accentColor: Hex.describe("The second colour of the headline area (the reference's coloured product name, say)."),
  mutedColor: Hex,
  headline: z.string(),
  subhead: z.string(),
  footLeft: z.string().describe("Usually the store's website in capitals; empty if the reference has none."),
  footLeftSub: z.string(),
  footRight: z.string(),
  cta: z.string().describe('A button only if the reference has one IN the picture; else empty.'),
  bullets: z.array(z.string()).describe('callouts / notes templates: 3–5 short TRUE features (max 6 words each); else empty.'),
  rows: z
    .array(z.object({ label: z.string(), us: z.boolean(), them: z.boolean() }))
    .describe('comparison template: 3–5 rows, each a TRUE fact of ours vs what the usual kind of product lacks; else empty.'),
  usLabel: z.string().describe('comparison: our column name (the brand or "Ours").'),
  themLabel: z.string().describe('comparison: the other column ("Typical kits") — never a real competitor\'s name.'),
  quote: z.string().describe('testimonial ONLY: a customer review copied VERBATIM from the facts; empty when the facts hold none (then do not pick testimonial).'),
  author: z.string().describe('The reviewer name exactly as in the facts, or empty.'),
  slots: z
    .array(z.object({ photo: z.number().int(), x: z.number(), y: z.number(), zoom: z.number(), fit: z.boolean() }))
    .describe('Slot 0 = the hero (the whole product, best photo); then the detail slots in the template order. x/y 0–100 = which part of the photo stays in view; zoom 1–2. fit = show the WHOLE photo (blurred fill around it) — for a hero whose product fills its photo edge to edge, so a tall or wide slot would cut it.'),
  note: z.string().describe('One sentence: what the reference does and how ours follows it.'),
});
type SpecModelT = z.infer<typeof SpecModel>;

const SYSTEM = `
You rebuild a proven static ad (the REFERENCE) for a different product, using
ONLY that product's own photos and true facts. The new ad must read as the
same concept: same layout, the same kind of type and colours, each line of
words doing the same job as the reference's line.

Layout — pick the closest template:
${TEMPLATES.map((t) => `  ${t.id}: ${t.label} (${t.slots} photo slot${t.slots > 1 ? 's' : ''})`).join('\n')}
(Each size adapts: a story stacks side-by-side layouts, a link ad lays them side by side.)
A reference built on a list of benefits → callouts; on a ✓/✗ table → comparison;
on a phone note or checklist → notes; on a customer quote → testimonial, but
ONLY when the facts contain a real review to quote word for word.

Photos are numbered from 0. Slot 0 is the hero: the photo that shows the
WHOLE product most clearly. Detail slots: close-ups showing what makes it
special (light, texture, a mechanism, a part people love) — different from
each other and from the hero. For each slot say which part of the photo
stays in view (x, y in percent) so the subject is centred, and zoom (1 =
cover) only to cut empty surroundings from a detail.

Words — same structure and length as the reference, rewritten for OUR
product. Keep the reference's case style (all lower case stays lower case).
TRUE claims only, from the product facts: never invent a launch ("just
released", "new") unless the facts say so, never invent a discount, review,
rating, award or deadline. Quantities (pieces, hours, sizes) only as the
facts state them. The website line is the product page's domain in capitals.
Never the reference's brand, product, people or website.

Colours: the reference's palette (card, text, accent), unless it clashes
with our photos' mood; then its closest fit.
`.trim();

function toSpec(m: SpecModelT, photoCount: number): CompositeSpec {
  const clamp = (i: number) => Math.min(Math.max(0, i), photoCount - 1);
  const quote = m.quote?.trim() ?? '';
  return withSpecDefaults({
    // A testimonial without a real quote has nothing to show: the plain hero instead.
    template: (m.template === 'testimonial' && !quote ? 'hero-only' : m.template) as CompositeSpec['template'],
    background: { kind: m.backgroundKind, photo: clamp(m.backgroundPhoto), color: m.backgroundColor },
    card: { on: m.cardOn, color: m.cardColor },
    fonts: { headline: m.headlineFont, body: m.bodyFont },
    colors: { text: m.textColor, accent: m.accentColor, muted: m.mutedColor },
    words: {
      headline: m.headline,
      subhead: m.subhead,
      footLeft: m.footLeft,
      footLeftSub: m.footLeftSub,
      footRight: m.footRight,
      cta: m.cta,
      bullets: m.bullets ?? [],
      rows: m.rows ?? [],
      usLabel: m.usLabel || 'Ours',
      themLabel: m.themLabel || 'The usual',
      quote,
      author: m.author ?? '',
    },
    slots: m.slots.map((s) => ({ photo: clamp(s.photo), x: Math.min(100, Math.max(0, s.x)), y: Math.min(100, Math.max(0, s.y)), zoom: Math.min(2.5, Math.max(1, s.zoom || 1)), fit: Boolean(s.fit) })),
  });
}

async function photoBlocks(product: FetchedProduct) {
  const content: Parameters<typeof structured>[0]['content'] = [
    {
      type: 'text',
      text:
        `OUR PRODUCT: ${product.title}\nPAGE: ${product.url || '(uploaded)'}\nFACTS:\n${product.facts || '(none given)'}\n` +
        (product.example
          ? `PERSONALISED PRODUCT — example personalisation to show: ${product.example}. The store photos show placeholders (YOUR TEAM, YOUR NAME, 00); prefer photos made with the example when there are any, and words may speak of making it yours.\n`
          : '') +
        '\nOUR PHOTOS:',
    },
  ];
  for (const [i, url] of product.photos.entries()) content.push({ type: 'text', text: `Photo ${i}` }, await imageBlock(url));
  return content;
}

/**
 * The design. With `instead`, a different take than that one (another
 * layout, other photos, other words). With `keep` — a proven design from the
 * library — its layout, colours, fonts, card and background stay exactly as
 * they are and only the words and the photos are fitted to this product.
 */
export async function designFromReference(
  referenceUrl: string,
  product: FetchedProduct,
  instead?: CompositeSpec | null,
  keep?: CompositeSpec | null,
  opts: { language?: string | null; headlineIdeas?: string[] | null } = {},
): Promise<{ spec: CompositeSpec; note: string }> {
  if (isMock()) return { spec: { ...DEFAULT_SPEC, words: { ...DEFAULT_SPEC.words, headline: product.title } }, note: '' };
  const content: Parameters<typeof structured>[0]['content'] = [{ type: 'text', text: 'REFERENCE AD:' }, await imageBlock(referenceUrl), ...(await photoBlocks(product))];
  content.push({
    type: 'text',
    text: keep
      ? `A PROVEN DESIGN for this reference is kept as it is: ${JSON.stringify({ template: keep.template, card: keep.card, fonts: keep.fonts, colors: keep.colors, background: keep.background.kind })}. Use the same template; write OUR words in the same shape and length as its words (${JSON.stringify({ headline: keep.words.headline, subhead: keep.words.subhead, footLeftSub: keep.words.footLeftSub, footRight: keep.words.footRight })}), true for our product; choose our photos for its slots.`
      : instead
      ? `A design already exists:\n${JSON.stringify({ template: instead.template, words: instead.words, slots: instead.slots })}\nMake a DIFFERENT take on the same reference: another fitting template or other photos, and a new headline angle — still true and still the reference's concept.`
      : 'Design the same ad for our product.',
  });
  if (opts.headlineIdeas?.length) {
    content.push({
      type: 'text',
      text: `HEADLINE IDEAS from the brand's copywriter — use the one that fits the reference's headline shape best (or adapt it), still true from the facts:\n${opts.headlineIdeas.map((h) => `- ${h}`).join('\n')}`,
    });
  }
  const m = await structured<SpecModelT>({ task: 'static-spec', system: SYSTEM + writeIn(opts.language), content, format: SpecModel });
  const spec = toSpec(m, product.photos.length);
  if (keep) {
    // The proven look is not the model's to change.
    return {
      spec: { ...spec, template: keep.template, card: keep.card, fonts: keep.fonts, colors: keep.colors, background: { ...spec.background, kind: keep.background.kind, color: keep.background.color }, useBrand: keep.useBrand },
      note: m.note,
    };
  }
  return { spec, note: m.note };
}

const Headlines = z.object({
  options: z.array(z.object({ headline: z.string(), subhead: z.string() })).describe('6 options, each a different angle, each in the reference headline\'s length and case.'),
});

/** More headline/subhead pairs for the same ad: true, in the reference's shape, different angles. */
export async function moreHeadlines(referenceUrl: string, product: FetchedProduct, spec: CompositeSpec, language?: string | null): Promise<{ headline: string; subhead: string }[]> {
  if (isMock()) return [{ headline: spec.words.headline, subhead: spec.words.subhead }];
  const content: Parameters<typeof structured>[0]['content'] = [{ type: 'text', text: 'REFERENCE AD:' }, await imageBlock(referenceUrl), ...(await photoBlocks(product))];
  content.push({ type: 'text', text: `CURRENT: headline "${spec.words.headline}", subhead "${spec.words.subhead}". Write 6 other pairs to test against it.` });
  const out = await structured<z.infer<typeof Headlines>>({
    task: 'headlines',
    system: `${SYSTEM}\n\nNow write only headline + subhead pairs for this ad. Angles to vary: the experience, a standout feature, the craft or challenge, the gift, the display piece, the place or story behind it. Each pair must be true from the facts.${writeIn(language)}`,
    content,
    format: Headlines,
  });
  return out.options.filter((o) => o.headline.trim());
}

/** Render every size, swap them in for the old files, then check the result (in the background). */
export async function renderAndCheck(adId: string, note?: string): Promise<void> {
  const [ad] = await db.select().from(staticAds).where(eq(staticAds.id, adId));
  if (!ad?.spec || !ad.product) throw new Error('This ad has no design to render.');
  const exports = await renderComposite(
    adId,
    withSpecDefaults(ad.spec),
    ad.product.photos,
    await brandKit(ad.brandId),
    sizesFor(ad.sizes).map((s) => s.id),
  );
  // The current files become a version (kept, restorable); the review does not carry over to new files.
  await replaceExports(ad, exports, {}, note);
  // QC failing to run is stored by checkStaticAd (verdict "error"), so nothing waits on it forever.
  void checkStaticAd(adId).catch((err) => console.warn('[static qc]', err instanceof Error ? err.message : err));
}

/**
 * Start a clone: the row is created at once (status working) and filled in
 * the background — fetch, design, render the sizes, check — so the page can
 * follow it. Either links or uploaded files for each side.
 */
export async function startClone(args: {
  brandId: string;
  referenceLink?: string | null;
  referenceUrl?: string | null;
  productLink?: string | null;
  product?: { title: string; facts: string; photos: string[] } | null;
  example?: string | null;
  /** A library entry's proven design, kept as it is. */
  baseSpec?: Record<string, unknown> | null;
  /** What that template was made for, to warn when the product is far from it. */
  templateKind?: string | null;
  language?: string | null;
  /** Headlines from the AI Copywriter to start from. */
  headlineIdeas?: string[] | null;
  sizes?: string[] | null;
}): Promise<string> {
  const [ad] = await db
    .insert(staticAds)
    .values({
      brandId: args.brandId,
      name: args.product?.title ?? 'Cloned ad',
      // Our first photo when uploaded; never the reference (it is someone else's ad).
      imageUrl: args.product?.photos?.[0] ?? '',
      kind: 'composite',
      referenceLink: args.referenceLink ?? null,
      referenceUrl: args.referenceUrl ?? null,
      language: args.language ?? null,
      sizes: args.sizes?.length ? args.sizes : null,
      layout: {
        ...(args.baseSpec ? { baseSpec: args.baseSpec, templateKind: args.templateKind ?? undefined } : {}),
        ...(args.headlineIdeas?.length ? { headlineIdeas: args.headlineIdeas.slice(0, 12) } : {}),
      },
      // The product's link is kept from the start: a retry fetches it again when the first try failed there.
      product: {
        ...(args.product ? { url: args.productLink ?? '', ...args.product } : { url: args.productLink ?? '', title: '', facts: '', photos: [] }),
        ...(args.example?.trim() ? { example: args.example.trim() } : {}),
      },
      // Waits its turn in the queue (one clone at a time: one Chrome, one Claude read).
      status: 'queued',
    })
    .returning({ id: staticAds.id });
  enqueueClone(ad.id);
  return ad.id;
}

/**
 * Make (or finish) a clone from wherever it stopped: the reference image,
 * the product, the design, the files — each step skipped when it is already
 * done. A first try and a retry are the same thing.
 */
export async function resumeClone(id: string): Promise<void> {
  try {
    // Claimed in one statement: only a queued (or failed, for a retry) ad starts, so the same ad is never made twice at once.
    const claimed = await db
      .update(staticAds)
      .set({ status: 'working', error: null, updatedAt: new Date() })
      .where(and(eq(staticAds.id, id), inArray(staticAds.status, ['queued', 'failed'])))
      .returning({ id: staticAds.id });
    if (!claimed.length) return;
    const [ad] = await db.select().from(staticAds).where(eq(staticAds.id, id));
    if (!ad) return;
    let referenceUrl = ad.referenceUrl;
    if (!referenceUrl && ad.referenceLink) {
      const cards = await fetchReferenceCards(ad.referenceLink);
      referenceUrl = cards[0];
      await db.update(staticAds).set({ referenceUrl, referenceOptions: cards.length > 1 ? cards : null, updatedAt: new Date() }).where(eq(staticAds.id, id));
    }
    if (!referenceUrl) throw new Error('The reference ad is missing — clone it again.');
    let product = ad.product as FetchedProduct | null;
    if (!product?.photos?.length) {
      if (!product?.url) throw new Error('The product is missing — clone it again.');
      product = { ...(await fetchProduct(product.url)), url: product.url, ...(product.example ? { example: product.example } : {}) };
    }
    await db
      .update(staticAds)
      .set({ referenceUrl, imageUrl: product.photos[0], name: (product.title || ad.name).slice(0, 160), product, updatedAt: new Date() })
      .where(eq(staticAds.id, id));
    if (!ad.spec) {
      // From the library with a proven design: keep it (stored on the row until the design exists).
      const fromLibrary = ad.layout as { baseSpec?: Partial<CompositeSpec>; templateKind?: string } | null;
      const keep = fromLibrary?.baseSpec;
      // A template made for another kind of product: say so on the ad (the editor shows it); go on anyway.
      if (keep && fromLibrary?.templateKind) {
        const fit = await checkTemplateFit({ template: fromLibrary.templateKind, productName: product.title, facts: product.facts }).catch(() => null);
        if (fit && fit.fit !== 'good') {
          await db.update(staticAds).set({ layout: { ...fromLibrary, fitNote: fit } }).where(eq(staticAds.id, id));
        }
      }
      const ideas = (ad.layout as { headlineIdeas?: string[] } | null)?.headlineIdeas ?? null;
      const { spec } = await designFromReference(referenceUrl, product, null, keep ? withSpecDefaults(keep) : null, { language: ad.language, headlineIdeas: ideas });
      await db.update(staticAds).set({ spec: spec as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(staticAds.id, id));
    }
    await renderAndCheck(id);
    const [done] = await db
      .update(staticAds)
      .set({ status: 'ready', error: null, updatedAt: new Date() })
      .where(eq(staticAds.id, id))
      .returning({ id: staticAds.id, name: staticAds.name, brandId: staticAds.brandId, exports: staticAds.exports });
    if (done) void emitStaticEvent(done);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const [failed] = await db
      .update(staticAds)
      .set({ status: 'failed', error, updatedAt: new Date() })
      .where(eq(staticAds.id, id))
      .returning({ id: staticAds.id, name: staticAds.name, brandId: staticAds.brandId });
    if (failed) void emitStaticEvent(failed, error);
  }
}

/**
 * Clones run one after another (a batch of ten at once would open ten
 * Chromes and ten Claude reads): each waits as "queued" for its turn.
 */
// On globalThis: the routes may each get their own copy of this module (dev), and two queues would run the same ad twice.
const Q = ((globalThis as unknown as { __staticCloneQueue?: { chain: Promise<void>; inQueue: Set<string> } }).__staticCloneQueue ??= {
  chain: Promise.resolve(),
  inQueue: new Set<string>(),
});
export function enqueueClone(id: string): void {
  if (Q.inQueue.has(id)) return;
  Q.inQueue.add(id);
  Q.chain = Q.chain.then(() => resumeClone(id)).finally(() => Q.inQueue.delete(id));
}

/** A failed (or stuck) ad back in the queue: it carries on from where it stopped. */
export async function retryClone(id: string): Promise<void> {
  await db
    .update(staticAds)
    .set({ status: 'queued', error: null, updatedAt: new Date() })
    .where(and(eq(staticAds.id, id), inArray(staticAds.status, ['failed', 'working', 'queued'])));
  enqueueClone(id);
}

/** Queued clones nothing is running (the app restarted): back in the queue. */
export async function kickQueue(brandId: string): Promise<void> {
  const waiting = await db
    .select({ id: staticAds.id })
    .from(staticAds)
    .where(and(eq(staticAds.brandId, brandId), eq(staticAds.status, 'queued')))
    .orderBy(asc(staticAds.createdAt));
  for (const w of waiting) enqueueClone(w.id);
}

/**
 * A batch: every reference × every product, each its own clone, queued.
 * With a library entry as the reference, its proven design is kept.
 */
export async function startBatch(args: {
  brandId: string;
  references: { link?: string | null; imageUrl?: string | null; baseSpec?: Record<string, unknown> | null; templateKind?: string | null }[];
  products: string[];
  example?: string | null;
  language?: string | null;
  sizes?: string[] | null;
  headlineIdeas?: string[] | null;
}): Promise<string[]> {
  const ids: string[] = [];
  const stamp = new Date().toISOString().slice(5, 16).replace('T', ' ');
  let n = 0;
  for (const ref of args.references) {
    for (const productLink of args.products) {
      n++;
      const [row] = await db
        .insert(staticAds)
        .values({
          brandId: args.brandId,
          name: `Batch ${stamp} · ${n}`,
          imageUrl: '',
          kind: 'composite',
          referenceLink: ref.link ?? null,
          referenceUrl: ref.imageUrl ?? null,
          language: args.language ?? null,
          sizes: args.sizes?.length ? args.sizes : null,
          layout: {
            ...(ref.baseSpec ? { baseSpec: ref.baseSpec, templateKind: ref.templateKind ?? undefined } : {}),
            ...(args.headlineIdeas?.length ? { headlineIdeas: args.headlineIdeas.slice(0, 12) } : {}),
          },
          product: { url: productLink, title: '', facts: '', photos: [], ...(args.example?.trim() ? { example: args.example.trim() } : {}) },
          status: 'queued',
        })
        .returning({ id: staticAds.id });
      ids.push(row.id);
    }
  }
  for (const id of ids) enqueueClone(id);
  return ids;
}

/**
 * Ads left "working" by a process that stopped (the app restarted mid-clone):
 * nothing will finish them, so after STALE_MIN they are marked failed, with
 * a retry offered.
 */
const STALE_MIN = 10;
export async function reapStale(brandId: string): Promise<void> {
  await db
    .update(staticAds)
    .set({ status: 'failed', error: 'It stopped before it finished (the app restarted?). Retry to carry on from where it stopped.' })
    .where(and(eq(staticAds.brandId, brandId), eq(staticAds.status, 'working'), lt(staticAds.updatedAt, new Date(Date.now() - STALE_MIN * 60_000))));
}
