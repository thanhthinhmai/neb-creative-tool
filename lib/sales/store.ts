import { and, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { products, salesDays, salesItems, salesShops, salesSources, socialProjects, videoBatches } from '../db/schema';
import { createProduct, isId, ProductError } from '../products/store';
import { fold } from '../products/match';
import { readSalesCsv, type DateOrder, type SoldItem } from './csv';
import { readShopify, readShopifySales } from './shopify';
import { noteOwnRead, noteSources, productPages, readOwn, readOwnSales, readOwnSources } from './ownSystem';
import { POSTED_ON, postLink, videoTag, type SalesSource } from './sources';
import { addDays, addWeeks, BASE_DAYS, byWorth, coverAfter, dayIn, groupOf, RECENT_DAYS, sameLink, weekOf, worthVideo, type DayRow, type SalesGroup } from './score';

/**
 * Best sellers (/products?tab=sales): what each shop sold, kept per product per
 * day, and which products to make videos for. It only ever suggests: a person
 * opens Batch with the product filled in and starts it there.
 */

export const VIDEO_DAYS = 30;
const HIDE_DAYS = 14;
/** Numbers older than this suggest nothing: an old file says nothing about now. */
const STALE_DAYS = 14;
/** Products with few orders shown at most (a print shop sells one of thousands). */
const MAX_QUIET = 300;
const MAX_CSV = 10 * 1024 * 1024;

export interface SalesRow {
  key: string;
  itemIds: string[];
  title: string;
  link: string | null;
  /** Its first photos: at the shop, else those kept in the library. */
  images: string[];
  /** Its product in the library; null = not there yet. */
  productId: string | null;
  shops: string[];
  group: SalesGroup;
  orders: number;
  units: number;
  /** Orders in a usual week; null = not enough days read. */
  usual: number | null;
  /** Per currency, "USD 1,234"; null = not shown to members. */
  revenue: { currency: string; amount: number }[] | null;
  refundShare: number;
  stock: number | null;
  /** Videos started for it in the last 30 days. */
  videos: number;
  /** Where its buyers of the last 30 days came from, most first: only the orders whose link is known. */
  sources: { source: SalesSource; orders: number }[];
  suggested: boolean;
  hidden: boolean;
}
export interface SalesShop {
  id: string;
  source: 'shopify' | 'own' | 'csv';
  shop: string;
  firstDay: string | null;
  lastDay: string | null;
  syncedAt: string | null;
  error: string | null;
}
export interface SalesView {
  connected: boolean;
  /** Why the last read of the person's own order system failed. */
  ownError: string | null;
  /** Where the orders of the last 30 days came from, all products together, most first; empty = not known. */
  sources: { source: SalesSource; orders: number }[];
  /** Being read right now, for some minutes. */
  sourcesReading: boolean;
  /** Products with few orders left out of rows. */
  left: number;
  shops: SalesShop[];
  rows: SalesRow[];
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Put one read into the shop: its days in first…last are replaced, so reading twice changes nothing. */
async function save(shopId: string, read: { firstDay: string; lastDay: string; currency: string | null; items: (SoldItem & { stock?: number | null; soldOut?: boolean })[] }, brandNewFrom?: string) {
  await db.transaction(async (tx) => {
    // Two reads of one shop at once: the second waits here.
    const [shop] = await tx.select().from(salesShops).where(eq(salesShops.id, shopId)).for('update');
    if (!shop) throw new ProductError(404, 'That shop was removed.');
    const have = await tx.select({ id: salesItems.id, externalId: salesItems.externalId, skus: salesItems.skus }).from(salesItems).where(eq(salesItems.shopId, shopId));
    const old = new Map(have.map((r) => [r.externalId, r]));
    for (let i = 0; i < have.length; i += 500)
      await tx.delete(salesDays).where(
        and(
          inArray(
            salesDays.itemId,
            have.slice(i, i + 500).map((r) => r.id),
          ),
          gte(salesDays.day, read.firstDay),
          lte(salesDays.day, read.lastDay),
        ),
      );
    for (const it of read.items) {
      const was = old.get(it.externalId);
      const set = {
        ...(it.title ? { title: it.title } : {}),
        ...(it.link ? { link: it.link } : {}),
        ...(it.images?.length ? { images: it.images } : {}),
        skus: [...new Set([...(was?.skus ?? []), ...it.skus])].slice(0, 200),
        stock: it.stock ?? null,
        soldOut: it.soldOut ?? false,
      };
      let id = was?.id;
      if (id) await tx.update(salesItems).set(set).where(eq(salesItems.id, id));
      else [{ id }] = await tx.insert(salesItems).values({ ...set, shopId, externalId: it.externalId, title: it.title || it.externalId }).returning({ id: salesItems.id });
      if (it.days.length) await tx.insert(salesDays).values(it.days.map((d) => ({ itemId: id!, ...d })));
    }
    // A shop first seen now sold nothing on the days its source was read before.
    const cover = coverAfter({ first: shop.firstDay, last: shop.lastDay }, (!shop.firstDay && brandNewFrom) || read.firstDay, read.lastDay);
    const now = new Date();
    await tx
      .update(salesShops)
      .set({ currency: read.currency ?? shop.currency, firstDay: cover.first, lastDay: cover.last, syncedAt: now, triedAt: now, error: null })
      .where(eq(salesShops.id, shopId));
    await match(tx, shop.brandId);
  });
}

/**
 * One design sold in several stores of the own system: copied from store to store
 * it keeps its page's name (/products/<this>), whatever its title became. The same
 * title says less: it is given to different designs. What a person said is no
 * library product stands alone.
 */
const designOf = (i: { link: string | null; productId: string | null; linkedByHand: boolean }, source: string | undefined): string | null =>
  source === 'own' && (i.productId || !i.linkedByHand) ? (i.link?.match(/\/products\/([^/?#]+)$/)?.[1] ?? null) : null;

/** Join items to the library by page link, by design, then by SKU with an item that has a product. What a person linked stays. */
async function match(tx: Tx | typeof db, brandId: string) {
  const lib = await tx.select({ id: products.id, link: products.link }).from(products).where(eq(products.brandId, brandId));
  const byLink = new Map(lib.flatMap((p) => (sameLink(p.link) ? [[sameLink(p.link)!, p.id] as const] : [])));
  const all = await tx.select({ i: salesItems, source: salesShops.source }).from(salesItems).innerJoin(salesShops, eq(salesShops.id, salesItems.shopId)).where(eq(salesShops.brandId, brandId));
  const items = all.map((r) => r.i);
  const set = async (i: (typeof items)[number], productId: string) => {
    i.productId = productId;
    await tx.update(salesItems).set({ productId }).where(eq(salesItems.id, i.id));
  };
  const free = (i: (typeof items)[number]) => !i.productId && !i.linkedByHand;
  for (const i of items.filter(free)) {
    const hit = byLink.get(sameLink(i.link) ?? '');
    if (hit) await set(i, hit);
  }
  const byDesign = new Map<string, Set<string>>();
  for (const { i, source } of all) {
    const d = i.productId && designOf(i, source);
    if (d) byDesign.set(d, (byDesign.get(d) ?? new Set()).add(i.productId!));
  }
  for (const { i, source } of all) {
    const hits = free(i) ? byDesign.get(designOf(i, source) ?? '') : undefined;
    if (hits?.size === 1) await set(i, [...hits][0]);
  }
  // A SKU two products of one shop share (a blank and a size) says nothing about either.
  const inShop = new Map<string, string>();
  const shared = new Set<string>();
  for (const i of items)
    for (const s of i.skus) {
      const k = `${i.shopId} ${s}`;
      if (inShop.has(k)) shared.add(s);
      inShop.set(k, i.id);
    }
  const bySku = new Map<string, string | null>();
  for (const i of items) if (i.productId) for (const s of i.skus) if (!shared.has(s)) bySku.set(s, bySku.has(s) && bySku.get(s) !== i.productId ? null : i.productId);
  for (const i of items.filter(free)) {
    const hits = new Set(i.skus.map((s) => bySku.get(s)).filter((x): x is string => Boolean(x)));
    if (hits.size === 1) await set(i, [...hits][0]);
  }
}

async function shopRow(brandId: string, source: SalesShop['source'], shop: string) {
  await db.insert(salesShops).values({ brandId, source, shop }).onConflictDoNothing();
  const [row] = await db
    .select()
    .from(salesShops)
    .where(and(eq(salesShops.brandId, brandId), eq(salesShops.source, source), eq(salesShops.shop, shop)));
  return row;
}

let reading: Promise<void> | null = null;

/** Read the connected Shopify store now. Pressed twice, both wait for the one read. */
export function syncShopify(brandId: string): Promise<void> {
  reading ??= (async () => {
    const s = readShopify();
    if (!s) throw new ProductError(400, 'No Shopify store connected (Settings › Sales).');
    const row = await shopRow(brandId, 'shopify', s.shop);
    try {
      const known = await db.select({ x: salesItems.externalId }).from(salesItems).where(eq(salesItems.shopId, row.id));
      // Too long since the last read for the short one to reach back to it: read as the first time.
      const again = Boolean(row.lastDay && row.lastDay >= addDays(new Date().toISOString().slice(0, 10), -30));
      await save(row.id, await readShopifySales(s, again, known.map((k) => k.x)));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await db.update(salesShops).set({ triedAt: new Date(), error }).where(eq(salesShops.id, row.id));
      throw new ProductError(502, error);
    }
  })().finally(() => {
    reading = null;
  });
  return reading;
}

/** Ask the stores for the pages and photos not known yet: what a video is made from, and what tells one design in several stores. */
async function findPages(shops: { id: string; brandId: string; shop: string }[]) {
  const sites = readOwn()?.read?.sites ?? {};
  await Promise.all(
    shops.map(async (shop) => {
      const items = sites[shop.shop] ? await db.select({ id: salesItems.id, x: salesItems.externalId, link: salesItems.link }).from(salesItems).where(and(eq(salesItems.shopId, shop.id), or(isNull(salesItems.link), eq(salesItems.images, [])))) : [];
      if (!items.length) return;
      const pages = await productPages(sites[shop.shop], items.map((i) => i.x));
      for (const i of items) {
        const page = pages.get(i.x);
        if (page) await db.update(salesItems).set({ link: i.link ?? page.link, images: page.images }).where(eq(salesItems.id, i.id));
      }
    }),
  );
  if (shops[0]) await match(db, shops[0].brandId);
}

/** The read of where buyers came from that is going on. On globalThis: Next loads this file apart for pages and for routes. */
const going = globalThis as { __salesSources?: Promise<void> | null };
/** It takes minutes, so nothing waits for it but the checks. */
export const sourcesRead = () => going.__salesSources ?? Promise.resolve();

/** Where buyers came from, when the system tells. Never throws. */
async function readSources(brandId: string): Promise<void> {
  const s = readOwn();
  if (!s?.read) return;
  const was = s.read.sources;
  try {
    const read = await readOwnSources(s);
    if (!read) return noteSources(s, { to: null, missing: true });
    const items = await db
      .select({ id: salesItems.id, x: salesItems.externalId })
      .from(salesItems)
      .innerJoin(salesShops, eq(salesShops.id, salesItems.shopId))
      .where(and(eq(salesShops.brandId, brandId), eq(salesShops.source, 'own'), inArray(salesShops.shop, s.read.shops)));
    const byNumber = new Map(items.map((i) => [i.x, i.id]));
    const rows = read.lines.flatMap(({ product, ...l }) => (byNumber.has(product) ? [{ itemId: byNumber.get(product)!, ...l }] : []));
    await db.transaction(async (tx) => {
      for (let i = 0; i < items.length; i += 500)
        await tx.delete(salesSources).where(
          and(
            inArray(
              salesSources.itemId,
              items.slice(i, i + 500).map((x) => x.id),
            ),
            gte(salesSources.day, read.firstDay),
          ),
        );
      for (let i = 0; i < rows.length; i += 500) await tx.insert(salesSources).values(rows.slice(i, i + 500));
    });
    noteSources(s, { to: read.lastDay, by: read.by });
  } catch (err) {
    noteSources(s, { to: was?.to ?? null, by: was?.by, error: err instanceof Error ? err.message : String(err) });
  }
}

let readingOwn: Promise<void> | null = null;

/** Read every shop of the person's own order system now. */
export function syncOwn(brandId: string): Promise<void> {
  readingOwn ??= (async () => {
    const s = readOwn();
    if (!s) throw new ProductError(400, 'No order system connected (Settings › Sales).');
    try {
      const known = new Set(s.read?.shops ?? []);
      // Shops left from another system are not this one's: no days are written for them.
      const mine = async () => (await db.select().from(salesShops).where(and(eq(salesShops.brandId, brandId), eq(salesShops.source, 'own')))).filter((x) => known.has(x.shop));
      const before = await mine();
      const lasts = before.map((x) => x.lastDay ?? '').sort();
      const read = await readOwnSales(s, lasts[0] || null);
      const from = lasts[0] && lasts[0] >= addDays(read.firstDay, -1) ? before.map((x) => x.firstDay).filter((x): x is string => Boolean(x)).sort()[0] : undefined;
      for (const shop of read.shops.keys()) {
        await shopRow(brandId, 'own', shop);
        known.add(shop);
      }
      // A shop with no order in these days is saved as well: it sold nothing.
      for (const row of await mine()) await save(row.id, { firstDay: read.firstDay, lastDay: read.lastDay, currency: null, items: read.shops.get(row.shop) ?? [] }, from);
      noteOwnRead(s, null, [...known], read.sites);
      await findPages(await mine());
      going.__salesSources ??= readSources(brandId).finally(() => {
        going.__salesSources = null;
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      noteOwnRead(s, error);
      throw new ProductError(502, error);
    }
  })().finally(() => {
    readingOwn = null;
  });
  return readingOwn;
}

/** Read all that is connected; one that fails does not stop the other. */
export async function syncAll(brandId: string): Promise<void> {
  const jobs = [...(readShopify() ? [syncShopify(brandId)] : []), ...(readOwn() ? [syncOwn(brandId)] : [])];
  if (!jobs.length) throw new ProductError(400, 'No shop connected yet (Settings › Sales).');
  const bad = (await Promise.allSettled(jobs)).flatMap((r) => (r.status === 'rejected' ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : []));
  if (bad.length) throw new ProductError(502, bad.join(' '));
}

/** When the connected Shopify store was last tried; null = never, undefined = none connected. */
export async function lastTry(brandId: string): Promise<Date | null | undefined> {
  const s = readShopify();
  if (!s) return undefined;
  const [row] = await db
    .select({ at: salesShops.triedAt })
    .from(salesShops)
    .where(and(eq(salesShops.brandId, brandId), eq(salesShops.source, 'shopify'), eq(salesShops.shop, s.shop)));
  return row?.at ?? null;
}

export async function importCsv(brandId: string, shopName: string, text: string, order: DateOrder) {
  const name = shopName.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw new ProductError(400, 'Type where these sales are from, like Etsy.');
  if (text.length > MAX_CSV) throw new ProductError(413, 'The file is over 10 MB: export a shorter time.');
  let file;
  try {
    file = readSalesCsv(text, dayIn(Intl.DateTimeFormat().resolvedOptions().timeZone, new Date()), order);
  } catch (err) {
    throw new ProductError(400, err instanceof Error ? err.message : String(err));
  }
  // "etsy" typed after "Etsy" is the same shop.
  const all = await db.select().from(salesShops).where(and(eq(salesShops.brandId, brandId), eq(salesShops.source, 'csv')));
  const row = all.find((s) => fold(s.shop) === fold(name)) ?? (await shopRow(brandId, 'csv', name));
  await save(row.id, file);
  return { shop: row.shop, products: file.items.length, firstDay: file.firstDay, lastDay: file.lastDay, cancelled: file.cancelled, unread: file.unread };
}

export async function removeShop(brandId: string, id: string) {
  if (!isId(id)) throw new ProductError(404, 'That shop is gone: reload the page.');
  const gone = await db.delete(salesShops).where(and(eq(salesShops.id, id), eq(salesShops.brandId, brandId))).returning({ id: salesShops.id });
  if (!gone.length) throw new ProductError(404, 'That shop is gone: reload the page.');
}

/** Videos started in the last 30 days: how many for a product, by its library name or by a link a batch was given. */
async function recentVideos(brandId: string) {
  const since = new Date(Date.now() - VIDEO_DAYS * 86_400_000);
  const made = await db
    .select({ id: socialProjects.id, name: socialProjects.productName })
    .from(socialProjects)
    .where(and(eq(socialProjects.brandId, brandId), gte(socialProjects.createdAt, since), isNotNull(socialProjects.runId)));
  const batches = await db.select({ items: videoBatches.items }).from(videoBatches).where(and(eq(videoBatches.brandId, brandId), gte(videoBatches.createdAt, since)));
  const linkOf = new Map(batches.flatMap((b) => b.items.flatMap((i) => (i.projectId && i.link ? [[i.projectId, sameLink(i.link)] as const] : []))));
  return (names: string[], links: (string | null)[]) => {
    const n = new Set(names.map((x) => fold(x).trim()).filter(Boolean));
    const l = new Set(links.map(sameLink).filter(Boolean));
    return made.filter((p) => l.has(linkOf.get(p.id) ?? '') || n.has(fold(p.name).trim())).length;
  };
}

export async function salesView(brandId: string, owner: boolean): Promise<SalesView> {
  const shops = await db.select().from(salesShops).where(eq(salesShops.brandId, brandId)).orderBy(salesShops.createdAt);
  const view: SalesView = {
    connected: Boolean(readShopify() || readOwn()),
    ownError: readOwn()?.read?.error ?? null,
    left: 0,
    sources: [],
    sourcesReading: Boolean(going.__salesSources),
    shops: shops.map((s) => ({ id: s.id, source: s.source, shop: s.shop, firstDay: s.firstDay, lastDay: s.lastDay, syncedAt: s.syncedAt?.toISOString() ?? null, error: s.error })),
    rows: [],
  };
  const read = new Map(shops.filter((s) => s.firstDay && s.lastDay).map((s) => [s.id, s]));
  if (!read.size) return view;
  const items = await db
    .select()
    .from(salesItems)
    .where(inArray(salesItems.shopId, [...read.keys()]));
  // The oldest day any shop's score looks at.
  const from = [...read.values()].map((s) => addDays(s.lastDay!, -(RECENT_DAYS + BASE_DAYS))).sort()[0];
  const days = await db
    .select({ d: salesDays })
    .from(salesDays)
    .innerJoin(salesItems, eq(salesItems.id, salesDays.itemId))
    .where(and(inArray(salesItems.shopId, [...read.keys()]), gte(salesDays.day, from)));
  const daysOf = new Map<string, DayRow[]>();
  for (const { d } of days) daysOf.set(d.itemId, [...(daysOf.get(d.itemId) ?? []), d]);
  const lib = new Map((await db.select().from(products).where(eq(products.brandId, brandId))).map((p) => [p.id, p]));
  const videosOf = await recentVideos(brandId);
  const since = addDays(new Date().toISOString().slice(0, 10), -VIDEO_DAYS);
  const came = await db
    .select({ itemId: salesSources.itemId, source: salesSources.source, orders: sql<number>`sum(${salesSources.orders})::int`, firsts: sql<number>`sum(${salesSources.firsts})::int` })
    .from(salesSources)
    .innerJoin(salesItems, eq(salesItems.id, salesSources.itemId))
    .where(and(inArray(salesItems.shopId, [...read.keys()]), gte(salesSources.day, since)))
    .groupBy(salesSources.itemId, salesSources.source);
  const cameTo = new Map<string, typeof came>();
  const allFrom = new Map<SalesSource, number>();
  for (const c of came) {
    cameTo.set(c.itemId, [...(cameTo.get(c.itemId) ?? []), c]);
    allFrom.set(c.source as SalesSource, (allFrom.get(c.source as SalesSource) ?? 0) + c.firsts);
  }
  view.sources = [...allFrom].map(([source, orders]) => ({ source, orders })).filter((x) => x.orders).sort((a, b) => b.orders - a.orders);

  const groups = new Map<string, typeof items>();
  for (const i of items) {
    const design = designOf(i, read.get(i.shopId)?.source);
    const key = i.productId ?? (design ? `design:${design}` : i.id);
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const now = new Date();
  const fresh = addDays(now.toISOString().slice(0, 10), -STALE_DAYS);
  for (const [key, list] of groups) {
    const parts = list.map((i) => {
      const s = read.get(i.shopId)!;
      return { i, s, w: weekOf(daysOf.get(i.id) ?? [], s.firstDay!, s.lastDay!) };
    });
    // Where it sells most gives its name and page.
    parts.sort((a, b) => b.w.orders - a.w.orders);
    const top = parts.map((x) => x.i);
    const w = addWeeks(parts.map((p) => p.w));
    if (!w.allUnits) continue;
    const p = lib.get(key);
    // Sold out only when no shop can sell it.
    const group = groupOf(w, list.every((i) => i.soldOut));
    const revenue = new Map<string, number>();
    for (const x of parts) if (x.w.revenue) revenue.set(x.s.currency ?? '', (revenue.get(x.s.currency ?? '') ?? 0) + x.w.revenue);
    const videos = videosOf([p?.productName ?? '', ...list.map((i) => i.title)], [p?.link ?? null, ...list.map((i) => i.link)]);
    const hidden = list.some((i) => i.hiddenUntil && i.hiddenUntil > now);
    const sources = new Map<SalesSource, number>();
    for (const c of list.flatMap((i) => cameTo.get(i.id) ?? [])) sources.set(c.source as SalesSource, (sources.get(c.source as SalesSource) ?? 0) + c.orders);
    const stocks = list.map((i) => i.stock).filter((x): x is number => x !== null);
    view.rows.push({
      key,
      itemIds: top.map((i) => i.id),
      title: p?.productName || top[0].title,
      link: p?.link ?? top.find((i) => i.link)?.link ?? null,
      images: top.find((i) => i.images.length)?.images ?? p?.photos.slice(0, 4) ?? [],
      productId: p?.id ?? null,
      shops: [...new Set(parts.map((x) => x.s.shop))],
      group,
      orders: w.orders,
      units: w.units,
      usual: w.usual,
      revenue: owner ? [...revenue].map(([currency, amount]) => ({ currency, amount })) : null,
      refundShare: w.allUnits ? w.refunded / w.allUnits : 0,
      stock: stocks.length ? Math.max(...stocks) : null,
      videos,
      sources: [...sources].map(([source, orders]) => ({ source, orders })).sort((a, b) => b.orders - a.orders),
      suggested: !hidden && parts.some((x) => x.s.lastDay! >= fresh) && worthVideo(group, videos),
      hidden,
    });
  }
  view.rows.sort(byWorth);
  let quiet = 0;
  const all = view.rows.length;
  view.rows = view.rows.filter((r) => r.group !== 'quiet' || ++quiet <= MAX_QUIET);
  view.left = all - view.rows.length;
  return view;
}

export interface VideoSales {
  /** Its product's page with this video's tag, one for each site it may be posted on; empty = the page is not known, or orders do not tell where buyers came from. */
  links: { on: (typeof POSTED_ON)[number]; url: string }[];
  /** Orders of the last 30 days that came by those links, most first. */
  orders: { source: SalesSource; orders: number }[];
}

/** A finished video: the product link to post with it, and the orders that link brought. */
export async function videoSales(brandId: string, runId: string): Promise<VideoSales> {
  const own = readOwn();
  if (!own?.read?.sources?.to) return { links: [], orders: [] };
  const [project] = await db.select({ id: socialProjects.id, name: socialProjects.productName, batchId: socialProjects.batchId }).from(socialProjects).where(and(eq(socialProjects.runId, runId), eq(socialProjects.brandId, brandId)));
  if (!project) return { links: [], orders: [] };
  const [batch] = project.batchId ? await db.select({ items: videoBatches.items }).from(videoBatches).where(eq(videoBatches.id, project.batchId)) : [];
  let page = batch?.items.find((i) => i.projectId === project.id)?.link ?? null;
  if (!page) {
    // Made without a batch: a library product of the very same name.
    const named = (await db.select({ name: products.productName, link: products.link }).from(products).where(eq(products.brandId, brandId))).filter((p) => p.name && fold(p.name).trim() === fold(project.name).trim());
    if (named.length === 1) page = named[0].link;
  }
  const since = addDays(new Date().toISOString().slice(0, 10), -VIDEO_DAYS);
  const orders = await db
    .select({ source: salesSources.source, orders: sql<number>`sum(${salesSources.firsts})::int` })
    .from(salesSources)
    .innerJoin(salesItems, eq(salesItems.id, salesSources.itemId))
    .innerJoin(salesShops, eq(salesShops.id, salesItems.shopId))
    .where(and(eq(salesShops.brandId, brandId), eq(salesSources.video, videoTag(runId)), gte(salesSources.day, since)))
    .groupBy(salesSources.source);
  return {
    links: page && /^https?:/.test(page) ? POSTED_ON.map((on) => ({ on, url: postLink(page, on, runId, own.linkExtra) })) : [],
    orders: orders.filter((o) => o.orders > 0).map((o) => ({ source: o.source as SalesSource, orders: o.orders })).sort((a, b) => b.orders - a.orders),
  };
}

async function itemsOf(brandId: string, ids: unknown) {
  const list = Array.isArray(ids) ? ids.filter(isId).slice(0, 50) : [];
  const rows = list.length
    ? (await db.select({ i: salesItems }).from(salesItems).innerJoin(salesShops, eq(salesShops.id, salesItems.shopId)).where(and(eq(salesShops.brandId, brandId), inArray(salesItems.id, list)))).map((r) => r.i)
    : [];
  if (!rows.length) throw new ProductError(404, 'That product is gone: reload the page.');
  return rows;
}
const those = (rows: { id: string }[]) =>
  inArray(
    salesItems.id,
    rows.map((r) => r.id),
  );

/** "Not now" for two weeks, or back. */
export async function hideItems(brandId: string, ids: unknown, hide: boolean) {
  const rows = await itemsOf(brandId, ids);
  await db
    .update(salesItems)
    .set({ hiddenUntil: hide ? new Date(Date.now() + HIDE_DAYS * 86_400_000) : null })
    .where(those(rows));
}

/** Say which library product these are (null: none of them). */
export async function linkItems(brandId: string, ids: unknown, productId: unknown) {
  const rows = await itemsOf(brandId, ids);
  if (productId !== null) {
    const [p] = isId(productId) ? await db.select({ id: products.id }).from(products).where(and(eq(products.id, productId), eq(products.brandId, brandId))) : [];
    if (!p) throw new ProductError(404, 'That library product is gone: reload the page.');
  }
  await db
    .update(salesItems)
    .set({ productId: productId as string | null, linkedByHand: true })
    .where(those(rows));
}

/** The page of a product whose sales came without one, asked of its own store and kept; null when none tells. */
async function findPage(rows: Awaited<ReturnType<typeof itemsOf>>): Promise<string | null> {
  const sites = readOwn()?.read?.sites ?? {};
  const shops = await db.select().from(salesShops).where(and(inArray(salesShops.id, rows.map((r) => r.shopId)), eq(salesShops.source, 'own')));
  for (const r of rows) {
    const site = sites[shops.find((s) => s.id === r.shopId)?.shop ?? ''];
    const page = site ? (await productPages(site, [r.externalId])).get(r.externalId) : null;
    if (!page) continue;
    const { link, images } = page;
    await db.update(salesItems).set({ link, images }).where(eq(salesItems.id, r.id));
    return link;
  }
  return null;
}

/** Its library product, added when it is not there: what Batch is opened with. */
export async function toLibrary(brandId: string, ids: unknown, link: unknown, userId: string | null): Promise<string> {
  const rows = await itemsOf(brandId, ids);
  const has = rows.find((r) => r.productId)?.productId;
  if (has) return has;
  const page = (typeof link === 'string' && link.trim()) || rows.find((r) => r.link)?.link || (await findPage(rows));
  if (!page) throw new ProductError(422, 'Its page was not found: paste its link, its photos and facts are read from it.');
  const lib = await db.select({ id: products.id, link: products.link }).from(products).where(eq(products.brandId, brandId));
  const same = lib.find((p) => p.link === page || (sameLink(p.link) !== null && sameLink(p.link) === sameLink(page)));
  const id = same?.id ?? (await createProduct(brandId, { productName: rows[0].title, link: page }, userId)).id;
  await db.update(salesItems).set({ productId: id }).where(those(rows));
  // The same product in another shop joins it by SKU.
  await match(db, brandId);
  return id;
}
