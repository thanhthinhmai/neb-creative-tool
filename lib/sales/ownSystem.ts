import { assertPublicUrl } from '../api/fetchUrl';
import { fold } from '../products/match';
import type { SoldItem } from './csv';
import { addDays, dayIn, type DayRow } from './score';
import { readSales, writeSales } from './settings';
import { cleanLinkExtra, sourceOf, sourceOfVisit, type SalesSource } from './sources';

/**
 * Orders from the person's own order system, by its API, read only. Its address
 * and key (sent as x-api-key) are typed in Settings › Sales. It has to answer in
 * this shape (written out for people in docs/guide/14-san-pham.md); one of the
 * two is enough:
 *   GET <address>/orders       one row per line item of its web stores
 *   GET <address>/etsy-orders  Etsy line items, paged by order
 * And when it has them, where each buyer came from; the first is preferred, as it knows
 * every order and not only the credited ones:
 *   GET <address>/revenue-email  orders with the visit they came by (utm…, referrer, channel)
 *   GET <address>/sales        the people orders are credited to
 *   GET <address>/sales/<id>   one's orders, with page_url
 * The rows carry the buyer's name and address and the API cannot leave them out:
 * only the product, the day and the counts are taken from a row, the rest is
 * dropped as it arrives. No price is given for store line items, so no revenue
 * is read from here.
 */

const TIMEOUT_MS = 60_000;
const SLOW_MS = 280_000;
const PAGE = 100;
/** Days asked for at once: the API joins a lot per row, so not many. */
const AT_ONCE = 3;
/** Where a day starts and ends. */
const TZ = 'America/New_York';
const FIRST_DAYS = 58;
/** Later reads go back this far before the last day read, for late refunds and cancellations. */
const OVERLAP_DAYS = 10;

export interface OwnSettings {
  /** The API's address, without a slash at the end. */
  address: string;
  apiKey: string;
  savedAt: number;
  /** What the key may read, as last checked. */
  check: { at: number; ok: boolean; stores: boolean; etsy: boolean; error?: string } | null;
  /** The last read, the shops this system has had (those of another system are left alone), and the web address of each store. */
  read?: { at: number; error: string | null; shops: string[]; sites?: Record<string, string>; sources?: SourcesRead } | null;
  /** Added to the product links of videos ("ref=anna"), for a system that credits an order by a code in the link. */
  linkExtra?: string;
}

/** How far the orders' links were read, and why the last read of them failed. missing: the system does not give them. */
export interface SourcesRead {
  to: string | null;
  error?: string;
  missing?: boolean;
  /** What it was read from: every order's visit, or the links of credited orders. */
  by?: 'visits' | 'credited';
}

/** The address of its documentation page is often what gets pasted: the API is where that page hangs. */
const apiRoot = (address: string) => address.replace(/\/+$/, '').replace(/\/(docs|swagger|docs-json|docs-yaml)$/i, '');

export const readOwn = (): OwnSettings | null => {
  const s = readSales().own;
  return s?.apiKey && s.address ? { ...s, address: apiRoot(s.address) } : null;
};

export function publicOwn() {
  const s = readOwn();
  return s ? { address: s.address, key: `•••${s.apiKey.slice(-4)}`, savedAt: s.savedAt, check: s.check, linkExtra: s.linkExtra ?? '', sources: Boolean(s.read?.sources?.to), credited: s.read?.sources?.by === 'credited' } : null;
}

class Refused extends Error {}
class Missing extends Refused {}
type Access = Pick<OwnSettings, 'address' | 'apiKey'>;
const UNKNOWN = 'Your order system gave an answer this app does not know. The format it has to answer in is in the Guide, under Products.';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `slow`: asked once, with minutes to answer: asking a busy system again would only pile up. */
async function get(to: Access, route: string, params: Record<string, string>, slow = false): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    let r: Response;
    try {
      r = await fetch(`${to.address}${route}?${new URLSearchParams(params)}`, { headers: { 'x-api-key': to.apiKey }, redirect: 'manual', signal: AbortSignal.timeout(slow ? SLOW_MS : TIMEOUT_MS) });
    } catch (err) {
      if (attempt < 2 && !slow) {
        await wait(2000 * (attempt + 1));
        continue;
      }
      throw new Error(`Could not reach your order system (${err instanceof Error ? err.message : String(err)}).`);
    }
    if ((r.status === 429 || r.status >= 500) && attempt < 3 && !slow) {
      await wait(2000 * 2 ** attempt);
      continue;
    }
    const j = (await r.json().catch(() => null)) as { data?: unknown; message?: unknown } | null;
    if (r.status === 401) throw new Error('Your order system refused the API key: it was replaced or typed wrong.');
    if (r.status === 404) throw new Missing(`Your order system has no ${route}.`);
    if (r.status === 403) throw new Refused(`Your order system has no ${route} this key may read.`);
    if (!r.ok) throw new Error(`Your order system answered ${r.status}${j?.message ? `: ${String(j.message).slice(0, 200)}` : ''}.`);
    if (!j?.data || typeof j.data !== 'object') throw new Error(UNKNOWN);
    return j.data as Record<string, unknown>;
  }
}

async function checkKey(to: Access): Promise<NonNullable<OwnSettings['check']>> {
  const at = Date.now();
  // A day still to come: the permission is checked without reading any order.
  const day = addDays(dayIn(TZ, new Date()), 2);
  let missing = 0;
  const may = async (route: string, params: Record<string, string>) => {
    try {
      await get(to, route, params);
      return true;
    } catch (err) {
      if (err instanceof Missing) missing++;
      if (err instanceof Refused) return false;
      throw err;
    }
  };
  try {
    const stores = await may('/orders', { startDate: day, endDate: day, take: '1' });
    const etsy = await may('/etsy-orders', { startDate: day, endDate: day, limit: '1' });
    return { at, ok: stores || etsy, stores, etsy, ...(stores || etsy ? {} : { error: missing === 2 ? `There is no /orders or /etsy-orders at ${to.address}: check the API address.` : 'The key works, but its account may not see orders: give it the permission to.' }) };
  } catch (err) {
    return { at, ok: false, stores: false, etsy: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** https only, as the key travels with every call; a system on this computer may use http. */
export function cleanAddress(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Type the API address in full, like https://api.example.com/v1.');
  }
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && here)) throw new Error('The API address has to start with https://.');
  if (u.username || u.password) throw new Error('Leave the user name and password out of the API address.');
  return apiRoot(`${u.origin}${u.pathname}`);
}

export async function saveOwn(input: { address?: string; apiKey?: string }) {
  const address = cleanAddress(input.address ?? '');
  const apiKey = (input.apiKey ?? '').trim();
  if (!/^[\x21-\x7e]{8,500}$/.test(apiKey)) throw new Error('Paste the API key of your order system (at least 8 characters, no spaces).');
  const check = await checkKey({ address, apiKey });
  const was = readOwn();
  writeSales({ own: { address, apiKey, savedAt: Date.now(), check, read: was?.address === address ? was.read : null, linkExtra: was?.address === address ? was.linkExtra : '' } });
}

export async function recheckOwn() {
  const s = readOwn();
  if (!s) throw new Error('No order system connected yet.');
  const check = await checkKey(s);
  writeSales({ own: { ...s, check } });
}

export function saveLinkExtra(x: unknown) {
  const s = readOwn();
  if (!s) throw new Error('No order system connected yet.');
  writeSales({ own: { ...s, linkExtra: cleanLinkExtra(x) } });
}

export const clearOwn = () => writeSales({ own: null });

/** Keep how a read went, unless the system was changed meanwhile. */
export function noteOwnRead(to: Access, error: string | null, shops?: string[], sites?: Record<string, string>) {
  const s = readOwn();
  if (s?.apiKey === to.apiKey && s.address === to.address) writeSales({ own: { ...s, read: { ...s.read, at: Date.now(), error, shops: shops ?? s.read?.shops ?? [], sites: { ...s.read?.sites, ...sites } } } });
}

export function noteSources(to: Access, sources: SourcesRead) {
  const s = readOwn();
  if (s?.read && s.apiKey === to.apiKey && s.address === to.address) writeSales({ own: { ...s, read: { ...s.read, sources } } });
}

// ---------- reading ----------

export interface StoreRow {
  _id?: string;
  name?: string | null;
  quantity?: number | null;
  orderTime?: string | null;
  title?: string | null;
  titleSearch?: string | null;
  cancelledAt?: string | null;
  lineItemId?: number | null;
  product_id?: number | null;
  refunds?: { refundLineItem?: { quantity?: string | number | null }[] | null }[] | null;
  store?: { name?: string | null; storeName?: string | null; storeUrl?: string | null } | null;
}
export interface EtsyRow {
  _id?: string;
  date?: string | null;
  shopName?: string | null;
  orderId?: string | null;
  productName?: string | null;
  sku?: string | null;
  quantity?: number | null;
  isRefund?: boolean;
  isCancel?: boolean;
  customStatus?: string | null;
}
/** One line sold, all that is kept of a row. */
export interface Sold {
  shop: string;
  /** The store's web address. */
  site?: string;
  id: string;
  title: string;
  sku: string | null;
  order: string;
  at: string;
  units: number;
  refunded: number;
}

/** "<title> (<variant>)" → the title: titleSearch is the same without the brackets, which tells where the variant starts. */
export function productTitle(title: string, search: string | null | undefined): string {
  if (title.endsWith(')') && search)
    for (let i = title.indexOf(' ('); i >= 0; i = title.indexOf(' (', i + 1)) if (`${title.slice(0, i)} ${title.slice(i + 2, -1)}`.trim() === search.trim()) return title.slice(0, i).trim();
  return title.trim();
}

/** Cancelled orders, and parcels sent again or given away (…-resend, …-gift), are not sales. */
export function storeSold(r: StoreRow): Sold | null {
  const title = productTitle(r.title ?? '', r.titleSearch);
  const units = Number(r.quantity) || 0;
  const shop = r.store?.name || r.store?.storeName;
  if (!shop || !title || !r._id || !r.orderTime || units <= 0 || r.cancelledAt || /-(resend|gift|gift resend)$/i.test((r.name ?? '').trim())) return null;
  const back = (r.refunds ?? []).flatMap((x) => x.refundLineItem ?? []).reduce((a, x) => a + (Number(x.quantity) || 0), 0);
  // Its SKUs name a blank and a size, shared by many designs: not kept, they would join different products.
  return { shop, site: r.store?.storeUrl?.trim() || undefined, id: r.product_id ? String(r.product_id) : fold(title).slice(0, 300), title, sku: null, order: r._id, at: r.orderTime, units, refunded: Math.min(units, back) };
}

/** Etsy rows have no listing number: a listing is known by its title. */
export function etsySold(r: EtsyRow): Sold | null {
  const title = (r.productName ?? '').trim();
  const units = Number(r.quantity) || 0;
  if (!r.shopName || !title || !r.orderId || !r.date || units <= 0 || r.isCancel || r.customStatus === 'Canceled') return null;
  return { shop: `Etsy: ${r.shopName}`, id: fold(title).replace(/\s+/g, ' ').slice(0, 300), title, sku: r.sku?.trim() || null, order: r.orderId, at: r.date, units, refunded: r.isRefund || r.customStatus === 'Refunded' ? units : 0 };
}

/** Lines → each shop's products by day. */
export function countSold(lines: Sold[], first: string, last: string): Map<string, SoldItem[]> {
  const shops = new Map<string, Map<string, { item: SoldItem; days: Map<string, DayRow & { ids: Set<string> }> }>>();
  for (const l of lines) {
    const at = new Date(l.at);
    if (Number.isNaN(at.getTime())) continue;
    const day = dayIn(TZ, at);
    if (day < first || day > last) continue;
    const items = shops.get(l.shop) ?? new Map();
    shops.set(l.shop, items);
    const it = items.get(l.id) ?? { item: { externalId: l.id, title: l.title.slice(0, 300), link: null, skus: [], days: [] }, days: new Map() };
    items.set(l.id, it);
    if (l.sku && !it.item.skus.includes(l.sku)) it.item.skus.push(l.sku);
    const d = it.days.get(day) ?? { day, orders: 0, units: 0, refunded: 0, revenue: 0, ids: new Set<string>() };
    it.days.set(day, d);
    d.ids.add(l.order);
    d.orders = d.ids.size;
    d.units += l.units;
    d.refunded += l.refunded;
  }
  return new Map(
    [...shops].map(([shop, items]) => [
      shop,
      [...items.values()].map(({ item, days }) => ({ ...item, days: [...days.values()].map((d) => ({ day: d.day, orders: d.orders, units: d.units, refunded: d.refunded, revenue: 0 })) })),
    ]),
  );
}

/** The first moment of a day in a time zone. */
export function startOf(tz: string, day: string): Date {
  for (let h = -14; h <= 14; h++) {
    const at = new Date(Date.parse(`${day}T00:00:00Z`) + h * 3_600_000);
    if (dayIn(tz, at) === day) return at;
  }
  return new Date(`${day}T00:00:00Z`);
}

const list = <T>(x: unknown): T[] => {
  if (!Array.isArray(x)) throw new Error(UNKNOWN);
  return x as T[];
};

/** A system that does not page would be asked for ever. */
const SAME_PAGE = 'Your order system gave the same page twice: it has to follow skip/take (orders) and page/limit (etsy-orders).';

async function storeDay(to: Access, day: string): Promise<Sold[]> {
  const range = { startAt: startOf(TZ, day).toISOString(), endAt: new Date(startOf(TZ, addDays(day, 1)).getTime() - 1).toISOString() };
  const got = new Map<string, Sold | null>();
  for (let skip = 0; ; skip += PAGE) {
    const d = await get(to, '/orders', { ...range, skip: String(skip), take: String(PAGE) });
    const rows = list<StoreRow>(d.items);
    const had = got.size;
    // A row can come twice when two orders share a second at a page's edge.
    for (const r of rows) got.set(`${r._id} ${r.lineItemId ?? r.name}`, storeSold(r));
    if (rows.length && got.size === had) throw new Error(SAME_PAGE);
    if (rows.length < PAGE) break;
  }
  return [...got.values()].filter((x): x is Sold => x !== null);
}

async function etsyDay(to: Access, day: string): Promise<Sold[]> {
  const got = new Map<string, Sold | null>();
  for (let page = 1; ; page++) {
    const d = await get(to, '/etsy-orders', { startDate: day, endDate: day, page: String(page), limit: String(PAGE) });
    const rows = list<EtsyRow>(d.data);
    const had = got.size;
    for (const r of rows) got.set(String(r._id), etsySold(r));
    if (rows.length && got.size === had) throw new Error(SAME_PAGE);
    if (!rows.length || page >= Number(d.totalPages)) break;
  }
  return [...got.values()].filter((x): x is Sold => x !== null);
}

export interface OwnRead {
  firstDay: string;
  lastDay: string;
  shops: Map<string, SoldItem[]>;
  sites: Record<string, string>;
}

/** Every shop's sales up to yesterday; `readTo` = the last day an earlier read covered. */
export async function readOwnSales(s: OwnSettings, readTo: string | null): Promise<OwnRead> {
  if (!s.check?.ok) throw new Error(s.check?.error ?? 'Check your order system first (Settings › Sales).');
  const lastDay = addDays(dayIn(TZ, new Date()), -1);
  const firstDay = [addDays(lastDay, -(FIRST_DAYS - 1)), ...(readTo ? [addDays(readTo, -(OVERLAP_DAYS - 1))] : [])].sort().at(-1)!;
  const jobs: (() => Promise<Sold[]>)[] = [];
  for (let day = firstDay; day <= lastDay; day = addDays(day, 1)) {
    const d = day;
    if (s.check.stores) jobs.push(() => storeDay(s, d));
    if (s.check.etsy) jobs.push(() => etsyDay(s, d));
  }
  const lines: Sold[] = [];
  let stop = false;
  await Promise.all(
    [...Array(AT_ONCE)].map(async () => {
      try {
        for (let job = jobs.shift(); job && !stop; job = jobs.shift()) for (const l of await job()) lines.push(l);
      } catch (err) {
        // One day missing would look like a day that sold nothing: the whole read fails.
        stop = true;
        throw err;
      }
    }),
  );
  return { firstDay, lastDay, shops: countSold(lines, firstDay, lastDay), sites: Object.fromEntries(lines.flatMap((l) => (l.site ? [[l.shop, l.site]] : []))) };
}

/** Days of links read the first time: what Best sellers and a video's page count over. */
const SOURCE_DAYS = 30;
/** Visits are asked for all at once: a real system took two minutes whether for a week or a month. */
const VISIT_ROWS = 10_000;
/** How an order came does not change later: only orders that arrived late are caught up. */
const VISIT_OVERLAP = 3;
const MAX_PAGES = 500;

interface VisitedOrder {
  _id?: string;
  /** The order's number. */
  orderId?: string | null;
  orderCreatedAt?: string | null;
  store?: { name?: string | null } | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  referrer?: string | null;
  channel?: string | null;
  lineItems?: { product_id?: number | string | null }[] | null;
}
interface CreditedOrder {
  _id?: string;
  /** Known already, when no link tells it. */
  from?: { source: SalesSource; video: string };
  name?: string | null;
  created_at?: string | null;
  cancelled_at?: string | null;
  page_url?: string | null;
  line_items?: { product_id?: number | string | null }[] | null;
}
export interface SourceLine {
  /** The store's own number of the product. */
  product: string;
  day: string;
  source: SalesSource;
  video: string;
  orders: number;
  firsts: number;
}

/** Orders → each product's orders by day, source and video. One order is counted once however many people are credited with it. */
export function countSources(orders: CreditedOrder[], first: string, last: string): SourceLine[] {
  const out = new Map<string, SourceLine>();
  const seen = new Set<string>();
  for (const o of orders) {
    const at = new Date(o.created_at ?? '');
    const from = o.from ?? sourceOf(o.page_url);
    if (!o._id || seen.has(o._id) || !from || o.cancelled_at || Number.isNaN(at.getTime()) || /-(resend|gift|gift resend)$/i.test((o.name ?? '').trim())) continue;
    seen.add(o._id);
    const day = dayIn(TZ, at);
    if (day < first || day > last) continue;
    const products = [...new Set((o.line_items ?? []).flatMap((l) => (l.product_id ? [String(l.product_id)] : [])))];
    products.forEach((product, i) => {
      const key = [product, day, from.source, from.video].join(' ');
      const l = out.get(key) ?? { product, day, ...from, orders: 0, firsts: 0 };
      out.set(key, l);
      l.orders++;
      if (!i) l.firsts++;
    });
  }
  return [...out.values()];
}

/** Every page of a list answered as { items, totalPages }. */
async function pages<T extends { _id?: string }>(to: Access, route: string, params: Record<string, string>): Promise<T[]> {
  const got = new Map<string, T>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const d = await get(to, route, { ...params, page: String(page), limit: String(PAGE) });
    const rows = list<T>(d.items);
    const had = got.size;
    for (const r of rows) got.set(String(r._id), r);
    if (rows.length && got.size === had) throw new Error('Your order system gave the same page twice: /sales has to follow page and limit.');
    if (!rows.length || page >= Number(d.totalPages)) break;
  }
  return [...got.values()];
}

export interface OwnSourcesRead {
  firstDay: string;
  lastDay: string;
  lines: SourceLine[];
  by: 'visits' | 'credited';
}

/** Days to read: 30 the first time, or when the last read was from the other list. */
function sourceDays(s: OwnSettings, by: OwnSourcesRead['by'], overlap: number) {
  const lastDay = addDays(dayIn(TZ, new Date()), -1);
  const was = s.read?.sources;
  const to = was?.by === by ? was.to : null;
  return { lastDay, firstDay: [addDays(lastDay, -(SOURCE_DAYS - 1)), ...(to ? [addDays(to, -(overlap - 1))] : [])].sort().at(-1)! };
}

/** Where the buyers of its orders came from, up to yesterday; null when the system does not tell (it is optional). */
export async function readOwnSources(s: OwnSettings): Promise<OwnSourcesRead | null> {
  return (await readVisits(s)) ?? (await readCredited(s));
}

/** From the visit kept of every order. */
async function readVisits(s: OwnSettings): Promise<OwnSourcesRead | null> {
  const { firstDay, lastDay } = sourceDays(s, 'visits', VISIT_OVERLAP);
  // Its days are another time zone's: a day more on both sides, cut by countSources.
  const orders = new Map<string, CreditedOrder>();
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const d = await get(s, '/revenue-email', { startDate: addDays(firstDay, -1), endDate: addDays(lastDay, 1), page: String(page), limit: String(VISIT_ROWS) }, true);
      const rows = list<VisitedOrder>(d.items);
      const had = orders.size;
      // Only the fields counted are kept: the row also carries the buyer's email.
      for (const o of rows) {
        const id = o.orderId ? `${o.store?.name ?? ''} ${o.orderId}` : String(o._id);
        orders.set(id, { _id: id, name: o.orderId, created_at: o.orderCreatedAt, from: sourceOfVisit(o), line_items: o.lineItems?.map((l) => ({ product_id: l.product_id })) });
      }
      if (!rows.length || page >= Number(d.totalPages)) break;
      if (orders.size === had) throw new Error('Your order system gave the same page twice: /revenue-email has to follow page and limit.');
    }
  } catch (err) {
    if (err instanceof Refused) return null;
    throw err;
  }
  return { firstDay, lastDay, by: 'visits', lines: countSources([...orders.values()], firstDay, lastDay) };
}

/** From the links of the orders credited to someone. */
async function readCredited(s: OwnSettings): Promise<OwnSourcesRead | null> {
  const { firstDay, lastDay } = sourceDays(s, 'credited', OVERLAP_DAYS);
  // Its days may be another time zone's: a day more on both sides, cut by countSources.
  const range = { startDate: addDays(firstDay, -1), endDate: addDays(lastDay, 1) };
  try {
    const people = (await pages<{ _id?: string; ordersCount?: number }>(s, '/sales', range)).filter((p) => p._id && p.ordersCount !== 0);
    const orders: CreditedOrder[] = [];
    // Only the fields counted are kept of an order: the rest of it is about the buyer.
    for (let i = 0; i < people.length; i += AT_ONCE)
      for (const some of await Promise.all(people.slice(i, i + AT_ONCE).map((p) => pages<CreditedOrder>(s, `/sales/${encodeURIComponent(p._id!)}`, range))))
        for (const o of some) orders.push({ _id: o._id, name: o.name, created_at: o.created_at, cancelled_at: o.cancelled_at, page_url: o.page_url, line_items: o.line_items?.map((l) => ({ product_id: l.product_id })) });
    return { firstDay, lastDay, by: 'credited', lines: countSources(orders, firstDay, lastDay) };
  } catch (err) {
    if (err instanceof Refused) return null;
    throw err;
  }
}

const PAGES_AT_ONCE = 50;

/**
 * Pages and first photos of products in their ShopBase store, by the store's public catalogue:
 * order rows name a product only by its number. What is not found is left out.
 */
export async function productPages(site: string, productIds: string[]): Promise<Map<string, { link: string; images: string[] }>> {
  const found = new Map<string, { link: string; images: string[] }>();
  const ids = productIds.filter((x) => /^\d+$/.test(x));
  try {
    const { origin } = await assertPublicUrl(site.replace(/^(http:\/\/|(?!https:))/i, 'https://'));
    for (let i = 0; i < ids.length; i += PAGES_AT_ONCE) {
      const r = await fetch(`${origin}/api/catalog/products_v2.json?ids=${ids.slice(i, i + PAGES_AT_ONCE).join(',')}&limit=${PAGES_AT_ONCE}&minimal=true`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      if (!r.ok) break;
      // A store that ignores `ids` answers with others: only those asked for count.
      for (const p of ((await r.json()) as { products?: { id?: number | string; handle?: string; images?: { src?: string }[] }[] }).products ?? [])
        if (p.handle && ids.includes(String(p.id)))
          found.set(String(p.id), {
            link: `${origin}/products/${encodeURIComponent(p.handle)}`,
            images: (p.images ?? []).flatMap((x) => (/^https:\/\//.test(x.src ?? '') ? [x.src!] : [])).slice(0, 4),
          });
    }
  } catch {
    /* the rest is asked for at the next read */
  }
  return found;
}
