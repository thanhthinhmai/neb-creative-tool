import { addDays, dayIn, type DayRow } from './score';
import type { SoldItem } from './csv';
import { readSales, writeSales } from './settings';

/**
 * A Shopify store's orders, read only, to know what sells (Settings › Sales).
 *
 * The owner makes an app for the store in Shopify's Dev Dashboard with the
 * scopes read_orders and read_products, installs it, and pastes its Client ID
 * and secret here; they are exchanged for a token that lasts a day (client
 * credentials grant: the app and the store must be in the same Shopify
 * organization). An older app made in the store's admin has a lasting token
 * (shpat_…) instead, which works too.
 *
 * Kept sealed in sales-settings.json (SECRET_FILE in lib/accounts/vault.ts); no
 * secret goes back to a page. The queries never ask for the customer, the
 * address or the email. read_orders gives the last 60 days.
 */

const VERSION = '2026-10';
const TIMEOUT_MS = 30_000;
/** The first read: as far back as read_orders surely gives. Later reads take the days scoring uses again, so refunds count. */
const FIRST_DAYS = 58;
const AGAIN_DAYS = 36;

export interface ShopifySettings {
  shop: string;
  clientId?: string;
  clientSecret?: string;
  token?: string;
  savedAt: number;
  check: { at: number; ok: boolean; name?: string; error?: string } | null;
}

export function readShopify(): ShopifySettings | null {
  const s = readSales().shopify;
  return s?.shop && (s.token || (s.clientId && s.clientSecret)) ? s : null;
}
const write = (shopify: ShopifySettings | null) => writeSales({ shopify });

/** For the page: the store, which kind of key and its last 4 characters, the last check. */
export function publicShopify() {
  const s = readShopify();
  return s ? { shop: s.shop, key: s.token ? `token •••${s.token.slice(-4)}` : `Client ID •••${s.clientId!.slice(-4)}`, savedAt: s.savedAt, check: s.check } : null;
}

/** "my-store", its admin link or "my-store.myshopify.com" → "my-store.myshopify.com". Only ever that host: the secret is sent to it. */
export function shopDomain(raw: string): string {
  const t = raw.trim().toLowerCase().replace(/^https?:\/\//, '');
  const name = t.match(/^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/)?.[1] ?? t.match(/^([a-z0-9][a-z0-9-]*)(?:\.myshopify\.com)?\/?$/)?.[1];
  if (!name) throw new Error('Type the store’s myshopify.com address (Shopify admin › Settings › Domains), like my-store.myshopify.com, not its own domain.');
  return `${name}.myshopify.com`;
}

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    // No redirect is followed: the secret goes to this store only.
    return await fetch(url, { ...init, method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const timeout = err instanceof Error && /timeout|abort/i.test(err.name + err.message);
    throw new Error(timeout ? 'Shopify did not answer in 30 s.' : `Could not reach Shopify (${err instanceof Error ? err.message : String(err)}).`);
  }
}

const tokens = new Map<string, { token: string; until: number }>();
const tokenKey = (s: ShopifySettings) => `${s.shop} ${s.clientId} ${s.clientSecret}`;

async function tokenOf(s: ShopifySettings): Promise<string> {
  if (s.token) return s.token;
  const hit = tokens.get(tokenKey(s));
  if (hit && hit.until > Date.now()) return hit.token;
  const r = await call(`https://${s.shop}/admin/oauth/access_token`, {
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: s.clientId!, client_secret: s.clientSecret! }),
  });
  const text = await r.text();
  let j: { access_token?: string; expires_in?: number; error?: string; error_description?: string } = {};
  try {
    j = JSON.parse(text);
  } catch {
    /* an HTML error page: its text is searched below */
  }
  if (!r.ok || !j.access_token) {
    if (/app_not_installed/.test(text)) throw new Error('The app is not installed on this store yet: install it from the Dev Dashboard, then check again.');
    if (/shop_not_permitted/.test(text)) throw new Error('This app and this store are not in the same Shopify organization: make the app in the Dev Dashboard of the store’s own organization.');
    if (r.status === 404 || (r.status >= 300 && r.status < 400)) throw new Error(`Shopify knows no store at ${s.shop}.`);
    throw new Error(`Shopify refused the Client ID and secret (${r.status}${j.error ? `: ${j.error_description || j.error}` : ''}).`);
  }
  tokens.set(tokenKey(s), { token: j.access_token, until: Date.now() + ((j.expires_in ?? 3600) - 300) * 1000 });
  return j.access_token;
}

class TooCostly extends Error {}
interface GqlError {
  message?: string;
  extensions?: { code?: string };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function gql<T>(s: ShopifySettings, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    const r = await call(`https://${s.shop}/admin/api/${VERSION}/graphql.json`, {
      headers: { 'content-type': 'application/json', 'x-shopify-access-token': await tokenOf(s) },
      body: JSON.stringify({ query, variables }),
    });
    if (r.status === 401 && !s.token && !renewed) {
      // The day's token ended early (the app was changed): take another once.
      renewed = true;
      tokens.delete(tokenKey(s));
      continue;
    }
    if (r.status === 401) throw new Error('Shopify refused the token: it was revoked, or belongs to another store.');
    const j = (await r.json().catch(() => ({}))) as { data?: T; errors?: GqlError[] | string };
    const errors: GqlError[] = typeof j.errors === 'string' ? [{ message: j.errors }] : (j.errors ?? []);
    const codes = errors.map((e) => e.extensions?.code);
    if ((r.status === 429 || r.status >= 500 || codes.includes('THROTTLED')) && attempt < 6) {
      await wait(1000 * 2 ** Math.min(attempt, 4));
      continue;
    }
    if (codes.includes('MAX_COST_EXCEEDED')) throw new TooCostly('Shopify found the query too large.');
    const said = errors.map((e) => e.message).join(' ');
    if (/not approved to access|protected customer data/i.test(said))
      throw new Error('Shopify does not let this app read orders yet: in the Dev Dashboard open the app’s access requests, ask for “Protected customer data access” (no name, email or address needed), then check again.');
    if (codes.includes('ACCESS_DENIED') || /access denied/i.test(said)) throw new Error(`The app lacks a permission: give it read_orders and read_products, install it again, then check. (${said.slice(0, 160)})`);
    // Part of an answer would be counted as fewer sales: any error stops the read.
    if (!r.ok || errors.length || !j.data) throw new Error(`Shopify answered ${r.status}${said ? `: ${said.slice(0, 200)}` : ''}.`);
    return j.data;
  }
}

interface ShopInfo {
  name: string;
  currencyCode: string;
  ianaTimezone: string;
}

async function checkShop(s: ShopifySettings): Promise<NonNullable<ShopifySettings['check']>> {
  const at = Date.now();
  try {
    // One order and one product are asked for as well, so a missing permission shows now.
    const d = await gql<{ shop: ShopInfo }>(s, '{ shop { name currencyCode ianaTimezone } orders(first: 1) { nodes { id } } products(first: 1) { nodes { id } } }');
    return { at, ok: true, name: d.shop.name };
  } catch (err) {
    return { at, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Save the store and its key, and check them at once. Saved even when refused, so the reason shows. */
export async function saveShopify(input: { shop?: string; clientId?: string; clientSecret?: string; token?: string }) {
  const shop = shopDomain(input.shop ?? '');
  const token = (input.token ?? '').trim();
  const clientId = (input.clientId ?? '').trim();
  const clientSecret = (input.clientSecret ?? '').trim();
  const plain = /^[\w-]{10,200}$/;
  if (token ? !plain.test(token) : !plain.test(clientId) || !plain.test(clientSecret)) throw new Error('Paste the app’s Client ID and secret (Dev Dashboard › your app › Settings), or an access token (shpat_…).');
  const s: ShopifySettings = { shop, ...(token ? { token } : { clientId, clientSecret }), savedAt: Date.now(), check: null };
  write({ ...s, check: await checkShop(s) });
  return publicShopify();
}

export async function recheckShopify() {
  const s = readShopify();
  if (!s) throw new Error('No Shopify store saved yet.');
  write({ ...s, check: await checkShop(s) });
  return publicShopify();
}

export function clearShopify() {
  tokens.clear();
  write(null);
}

// ---------- reading ----------

interface Line {
  quantity: number;
  currentQuantity: number;
  sku: string | null;
  title: string;
  product: { id: string } | null;
  discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: string } };
}
interface Lines {
  nodes: Line[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
interface Order {
  id: string;
  createdAt: string;
  cancelledAt: string | null;
  test: boolean;
  lineItems: Lines;
}
interface ProductNode {
  id: string;
  title: string;
  handle: string;
  status: string;
  onlineStoreUrl: string | null;
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  totalInventory: number;
  tracksInventory: boolean;
  variants: { nodes: { availableForSale: boolean; sku: string | null }[]; pageInfo: { hasNextPage: boolean } };
}

const LINES = `nodes { quantity currentQuantity sku title product { id } discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } } pageInfo { hasNextPage endCursor }`;
const ORDERS = `query ($n: Int!, $after: String, $q: String!) { orders(first: $n, after: $after, query: $q, sortKey: CREATED_AT) { nodes { id createdAt cancelledAt test lineItems(first: 20) { ${LINES} } } pageInfo { hasNextPage endCursor } } }`;
const MORE_LINES = `query ($id: ID!, $after: String) { order(id: $id) { lineItems(first: 100, after: $after) { ${LINES} } } }`;
const PRODUCTS = `query ($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title handle status onlineStoreUrl featuredMedia { preview { image { url } } } totalInventory tracksInventory variants(first: 50) { nodes { availableForSale sku } pageInfo { hasNextPage } } } } }`;

/** Orders → each product's days. Cancelled and test orders, tips and products since deleted are left out. */
export function countOrders(orders: Order[], tz: string, first: string, last: string): Map<string, SoldItem> {
  const items = new Map<string, SoldItem>();
  for (const o of orders) {
    if (o.cancelledAt || o.test) continue;
    const day = dayIn(tz, new Date(o.createdAt));
    if (day < first || day > last) continue;
    const seen = new Set<string>();
    for (const l of o.lineItems.nodes) {
      if (!l.product || l.quantity <= 0) continue;
      const id = l.product.id;
      let it = items.get(id);
      if (!it) items.set(id, (it = { externalId: id, title: l.title, link: null, skus: [], days: [] }));
      if (l.sku && !it.skus.includes(l.sku)) it.skus.push(l.sku);
      let d: DayRow | undefined = it.days.find((x) => x.day === day);
      if (!d) it.days.push((d = { day, orders: 0, units: 0, refunded: 0, revenue: 0 }));
      // Two sizes of one product in one order are one order.
      if (!seen.has(id)) d.orders++;
      seen.add(id);
      d.units += l.quantity;
      d.refunded += l.quantity - l.currentQuantity;
      d.revenue += Number(l.discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount) * l.currentQuantity;
    }
  }
  return items;
}

export interface ShopifyRead {
  currency: string;
  firstDay: string;
  lastDay: string;
  items: (SoldItem & { stock: number | null; soldOut: boolean })[];
}

/** The store's sales up to yesterday (its time zone), and every product that sold or is in `known`, as it is now. */
export async function readShopifySales(s: ShopifySettings, readBefore: boolean, known: string[]): Promise<ShopifyRead> {
  const { shop } = await gql<{ shop: ShopInfo }>(s, '{ shop { name currencyCode ianaTimezone } }');
  const lastDay = addDays(dayIn(shop.ianaTimezone, new Date()), -1);
  const firstDay = addDays(lastDay, -((readBefore ? AGAIN_DAYS : FIRST_DAYS) - 1));
  // Asked from a day earlier in UTC, so the first day is whole in any time zone; countOrders cuts to the days.
  const q = `created_at:>='${addDays(firstDay, -1)}T00:00:00Z'`;
  const orders: Order[] = [];
  let after: string | null = null;
  let n = 40;
  for (;;) {
    let page: { orders: { nodes: Order[]; pageInfo: Lines['pageInfo'] } };
    try {
      page = await gql(s, ORDERS, { n, after, q });
    } catch (err) {
      if (!(err instanceof TooCostly) || n <= 5) throw err;
      n = Math.floor(n / 2);
      continue;
    }
    for (const o of page.orders.nodes) {
      while (o.lineItems.pageInfo.hasNextPage) {
        const more: { order: { lineItems: Lines } | null } = await gql(s, MORE_LINES, { id: o.id, after: o.lineItems.pageInfo.endCursor });
        if (!more.order) break;
        o.lineItems = { nodes: [...o.lineItems.nodes, ...more.order.lineItems.nodes], pageInfo: more.order.lineItems.pageInfo };
      }
      orders.push(o);
    }
    if (!page.orders.pageInfo.hasNextPage) break;
    after = page.orders.pageInfo.endCursor;
  }
  const items = countOrders(orders, shop.ianaTimezone, firstDay, lastDay);

  const ids = [...new Set([...items.keys(), ...known])];
  const now = new Map<string, ProductNode>();
  for (let i = 0; i < ids.length; i += 10) {
    const d = await gql<{ nodes: (ProductNode | null)[] }>(s, PRODUCTS, { ids: ids.slice(i, i + 10) });
    for (const p of d.nodes) if (p?.id) now.set(p.id, p);
  }
  return {
    currency: shop.currencyCode,
    firstDay,
    lastDay,
    items: ids.map((id) => {
      const it = items.get(id) ?? { externalId: id, title: '', link: null, skus: [], days: [] };
      const p = now.get(id);
      // Deleted from the store since: nothing to make a video for.
      if (!p) return { ...it, stock: null, soldOut: true };
      const buyable = p.variants.nodes.some((v) => v.availableForSale) || p.variants.pageInfo.hasNextPage;
      return {
        ...it,
        title: p.title,
        link: p.onlineStoreUrl,
        images: p.featuredMedia?.preview?.image ? [p.featuredMedia.preview.image.url] : [],
        skus: [...new Set([...it.skus, ...p.variants.nodes.flatMap((v) => (v.sku ? [v.sku] : []))])],
        stock: p.tracksInventory ? p.totalInventory : null,
        soldOut: p.status === 'DRAFT' || p.status === 'ARCHIVED' || !buyable,
      };
    }),
  };
}
