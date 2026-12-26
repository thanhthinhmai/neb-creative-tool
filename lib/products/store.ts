import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db';
import { products } from '../db/schema';
import { sameLink } from '../sales/score';
import { carryFacts, MAX_FACTS } from './facts';

/**
 * The product library (/products): each product kept once — its name, its page
 * (photos and facts are read from it), photos of our own, facts for the writer and tags — and
 * picked in schedules and in Batch. Anyone signed in can add and change them.
 */

export class ProductError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface LibraryProduct {
  id: string;
  productName: string;
  link: string;
  facts: string;
  tags: string[];
  /** Added by a person, used with the page's: "/generated/….jpg". */
  photos: string[];
  createdAt: string;
  updatedAt: string;
}

const shape = (r: typeof products.$inferSelect): LibraryProduct => ({
  id: r.id,
  productName: r.productName,
  link: r.link,
  facts: r.facts,
  tags: r.tags,
  photos: r.photos,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export const isId = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x);

/** "Dodgers, Día de los Muertos ,dodgers" → ["Dodgers", "Día de los Muertos"]. */
export function cleanTags(x: unknown): string[] {
  const list = (Array.isArray(x) ? x : String(x ?? '').split(','))
    .map((t) => String(t).replace(/\s+/g, ' ').trim().slice(0, 40))
    .filter(Boolean);
  const seen = new Set<string>();
  const out = list.filter((t) => {
    const k = t.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (out.length > 20) throw new ProductError(400, 'At most 20 tags a product.');
  return out;
}

/** Own photos kept for a product; a video takes 10 in all, with those of its page. */
export const MAX_PHOTOS = 8;

/** Only photos this app stored (POST /api/products/photos gives their addresses). */
function cleanPhotos(x: unknown): string[] {
  const list = [...new Set((Array.isArray(x) ? x : []).map(String))];
  if (list.some((u) => !/^\/generated\/[\w-]+\.jpg$/.test(u))) throw new ProductError(400, 'Upload the photos first.');
  if (list.length > MAX_PHOTOS) throw new ProductError(400, `At most ${MAX_PHOTOS} photos a product.`);
  return list;
}

interface Input {
  productName?: unknown;
  link?: unknown;
  facts?: unknown;
  tags?: unknown;
  photos?: unknown;
}

function clean(input: Input, partial: boolean) {
  const out: Partial<{ productName: string; link: string; facts: string; tags: string[]; photos: string[] }> = {};
  if (!partial || input.link !== undefined) {
    const link = String(input.link ?? '').trim();
    if (!/^https?:\/\/\S+\.\S+/.test(link)) throw new ProductError(400, 'Paste the product’s page link (https://…): its photos and facts are read from it.');
    out.link = link.slice(0, 1000);
  }
  if (!partial || input.productName !== undefined) out.productName = String(input.productName ?? '').trim().slice(0, 200);
  if (!partial || input.facts !== undefined) out.facts = String(input.facts ?? '').trim().slice(0, MAX_FACTS);
  if (!partial || input.tags !== undefined) out.tags = cleanTags(input.tags);
  if (input.photos !== undefined) out.photos = cleanPhotos(input.photos);
  return out;
}

const taken = (err: unknown) => /products_brand_link_uidx|duplicate key/i.test(String((err as { cause?: unknown })?.cause ?? err));

export async function listProducts(brandId: string): Promise<LibraryProduct[]> {
  const rows = await db.select().from(products).where(eq(products.brandId, brandId)).orderBy(asc(products.productName), asc(products.createdAt));
  return rows.map(shape);
}

export async function createProduct(brandId: string, input: Input, createdBy: string | null): Promise<LibraryProduct> {
  const v = clean(input, false) as { productName: string; link: string; facts: string; tags: string[]; photos?: string[] };
  try {
    const [row] = await db.insert(products).values({ brandId, ...v, createdBy }).returning();
    return shape(row);
  } catch (err) {
    if (taken(err)) throw new ProductError(409, 'That link is in the library already.');
    throw err;
  }
}

export async function updateProduct(brandId: string, id: string, input: Input): Promise<LibraryProduct> {
  if (!isId(id)) throw new ProductError(404, 'That product is gone — reload the page.');
  const v = clean(input, true);
  try {
    const [row] = await db
      .update(products)
      .set({ ...v, updatedAt: new Date() })
      .where(and(eq(products.id, id), eq(products.brandId, brandId)))
      .returning();
    if (!row) throw new ProductError(404, 'That product is gone — reload the page.');
    return shape(row);
  } catch (err) {
    if (taken(err)) throw new ProductError(409, 'Another product has that link.');
    throw err;
  }
}

export async function deleteProduct(brandId: string, id: string): Promise<void> {
  if (!isId(id)) throw new ProductError(404, 'That product is gone — reload the page.');
  const gone = await db.delete(products).where(and(eq(products.id, id), eq(products.brandId, brandId))).returning({ id: products.id });
  if (!gone.length) throw new ProductError(404, 'That product is gone — reload the page.');
}

/**
 * Facts corrected on one video, kept for the product's later ones: only the lines changed
 * between `before` and `after` (lib/products/facts.ts).
 */
export async function keepFacts(brandId: string, id: string, before: string, after: string): Promise<LibraryProduct> {
  if (!isId(id)) throw new ProductError(404, 'That product is gone — reload the page.');
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(products).where(and(eq(products.id, id), eq(products.brandId, brandId))).for('update');
    if (!p) throw new ProductError(404, 'That product is gone — reload the page.');
    const facts = carryFacts(p.facts, before, after);
    if (facts.length > MAX_FACTS) throw new ProductError(400, `The product’s facts would pass ${MAX_FACTS} characters: shorten them in Products.`);
    const [row] = await tx.update(products).set({ facts, updatedAt: new Date() }).where(eq(products.id, id)).returning();
    return shape(row);
  });
}

/** This id when it is a product of the brand's library, else null. */
export async function productIdIn(brandId: string, id: unknown): Promise<string | null> {
  if (!isId(id)) return null;
  const [row] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, id), eq(products.brandId, brandId)));
  return row?.id ?? null;
}

/** The library product behind any of these links (its page, or a photo given as its link): its id and own photos. */
export async function libraryMatch(brandId: string, links: (string | null | undefined)[]): Promise<{ id: string | null; photos: string[] }> {
  const given = links.filter((l): l is string => Boolean(l));
  if (!given.length) return { id: null, photos: [] };
  const pages = new Set(given.map(sameLink).filter(Boolean));
  const rows = await db.select({ id: products.id, link: products.link, photos: products.photos }).from(products).where(eq(products.brandId, brandId));
  const hit = rows.find((r) => given.includes(r.link)) ?? rows.find((r) => pages.has(sameLink(r.link)));
  return { id: hit?.id ?? null, photos: hit?.photos ?? [] };
}

/** The photos a video is made from: the page's first one stays first, then our own, then the page's others; 10 in all. */
export const withOwn = (page: string[], own: string[]): string[] => [...new Set([...page.slice(0, 1), ...own, ...page.slice(1)])].slice(0, 10);

/** A product as a schedule keeps it: picked from the library (productId) or typed in. */
export interface ProductRef {
  productId?: string;
  productName: string;
  link: string;
  facts?: string;
  tags?: string[];
}

/**
 * The products as they are now: one picked from the library takes its current name,
 * link, facts and tags (a product since deleted keeps what the schedule saved);
 * one typed in takes the facts and tags of a library product with the same link.
 */
export async function resolveProducts(brandId: string, list: ProductRef[]): Promise<ProductRef[]> {
  if (!list.length) return [];
  // A library is small (tens of products): read it whole.
  const rows = await db.select().from(products).where(eq(products.brandId, brandId));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byLink = new Map(rows.map((r) => [r.link, r]));
  return list.map((p) => {
    const r = (p.productId && byId.get(p.productId)) || byLink.get(p.link);
    if (!r) return { ...p, facts: p.facts ?? '', tags: p.tags ?? [] };
    return { productId: r.id, productName: r.productName || p.productName, link: r.link, facts: r.facts, tags: r.tags };
  });
}
