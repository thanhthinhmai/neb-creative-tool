// npm run check:sales: lib/sales (scoring, CSV, Shopify with its answers mocked); nothing leaves this computer.
// With SALES_TEST_DB=<an empty database's url> the store is checked too (it migrates and fills that database).
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.BROWSER_PROFILES_DIR = path.join(mkdtempSync(path.join(os.tmpdir(), 'sales-t-')), 'browser');
process.env.VAULT_KEY = randomBytes(32).toString('base64');
if (process.env.SALES_TEST_DB) process.env.DATABASE_URL = process.env.SALES_TEST_DB;

let ok = 0;
let bad = 0;
const t = (name: string, cond: boolean, extra?: unknown) => {
  console.log(cond ? 'OK  ' : 'FAIL', name, cond || extra === undefined ? '' : JSON.stringify(extra));
  if (cond) ok++;
  else bad++;
};
const fails = async (f: () => unknown, re: RegExp) => {
  try {
    await f();
    return false;
  } catch (e) {
    return re.test((e as Error).message) || (e as Error).message;
  }
};

// ---- Shopify, mocked ----
const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
let mode: 'ok' | 'denied' | 'protected' | 'notinstalled' | 'costly' = 'ok';
let throttled = 0;
let refunded = false;
const line = (id: number, q: number, cur = q, price = '10.0') => ({ quantity: q, currentQuantity: cur, sku: `SKU-${id}`, title: `P${id}`, product: id ? { id: `gid://shopify/Product/${id}` } : null, discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: price } } });
const none = { hasNextPage: false, endCursor: null };
const ago = (days: number, hour = 12) => {
  const d = new Date(Date.now() - 5 * 3_600_000); // The test shop is in New York: its day, not the one in UTC.
  d.setUTCHours(hour, 0, 0, 0);
  return new Date(d.getTime() - days * 86_400_000).toISOString();
};
function gqlAnswer(q: string, v: Record<string, unknown>) {
  if (/nodes\(ids/.test(q))
    return {
      nodes: (v.ids as string[]).map((id) => {
        const n = id.split('/').pop();
        if (n === '9') return null;
        return { id, title: `Product ${n}`, handle: `p-${n}`, status: 'ACTIVE', onlineStoreUrl: `https://shop.test/products/p-${n}`, featuredMedia: n === '2' ? null : { preview: { image: { url: `https://cdn.shopify.com/${n}.jpg` } } }, totalInventory: 7, tracksInventory: n !== '2', variants: { nodes: [{ availableForSale: n !== '3', sku: `SKU-${n}` }], pageInfo: none } };
      }),
    };
  if (/order\(id/.test(q)) return { order: { lineItems: { nodes: [line(2, 1)], pageInfo: none } } };
  if (/products\(first: 1\)/.test(q)) return { shop: { name: 'Test shop', currencyCode: 'USD', ianaTimezone: 'America/New_York' }, orders: { nodes: [] }, products: { nodes: [] } };
  if (/orders\(first/.test(q)) {
    if (!v.after)
      return {
        orders: {
          nodes: [
            // Two lines of product 1 in one order; its lines go on on a second page.
            { id: 'o1', createdAt: ago(2), cancelledAt: null, test: false, lineItems: { nodes: [line(1, 2, refunded ? 0 : 2), line(1, 1), line(0, 1)], pageInfo: { hasNextPage: true, endCursor: 'l1' } } },
            { id: 'o2', createdAt: ago(2), cancelledAt: ago(1), test: false, lineItems: { nodes: [line(1, 50)], pageInfo: none } },
            { id: 'o3', createdAt: ago(2), cancelledAt: null, test: true, lineItems: { nodes: [line(1, 50)], pageInfo: none } },
          ],
          pageInfo: { hasNextPage: true, endCursor: 'c1' },
        },
      };
    return {
      orders: {
        nodes: [...Array(8)].map((_, i) => ({ id: `r${i}`, createdAt: ago(1 + (i % 6)), cancelledAt: null, test: false, lineItems: { nodes: [line(1, 1), ...(i < 6 ? [line(3, 1)] : []), ...(i < 2 ? [line(9, 1)] : [])], pageInfo: none } })),
        pageInfo: none,
      },
    };
  }
  return { shop: { name: 'Test shop', currencyCode: 'USD', ianaTimezone: 'America/New_York' } };
}
const PAGES: Record<string, string> = { 77: 'home-jersey', 90: 'new-hit', 91: 'new-hit', 92: 'another', 999: 'not-asked' };
// ---- the person's own order system, mocked ----
let ownMode: 'ok' | 'badkey' | 'nostores' | 'none' | 'odd' = 'ok';
let ownFlaky = 0;
const ownAsked: URL[] = [];
const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso));
const ownStore = (n: number, x: Record<string, unknown> = {}) => ({ _id: `o${n}`, name: `#${n}-ST01`, quantity: 1, orderTime: ago(1 + (n % 6)), title: 'Team Jersey (Home) (Red / M)', titleSearch: 'Team Jersey (Home) Red / M', sku: 'TEE-M', customer: 'Jane Doe', email: 'jane@example.com', lineItemId: n, product_id: 77, refunds: [], store: { name: 'ST01', storeUrl: 'https://example.com/' }, ...x });
const OWN_STORE = [
  ...[...Array(130)].map((_, n) => ownStore(n, { orderTime: ago(2) })),
  ownStore(200, { name: '#200-ST01-resend' }),
  ownStore(201, { cancelledAt: ago(1) }),
  ownStore(202, { product_id: 78, title: 'Refunded Cap (M)', titleSearch: 'Refunded Cap M', quantity: 2, refunds: [{ refundLineItem: [{ quantity: '1' }] }] }),
  ownStore(203, { store: { name: 'ST02' }, product_id: 79, title: 'Other design (M)', titleSearch: 'Other design M', orderTime: ago(20) }),
];
const OWN_ETSY = [...Array(7)].flatMap((_, n) => [1, 2].map((l) => ({ _id: `e${n}-${l}`, date: ago(3), shopName: 'MyShop', orderId: n === 6 ? null : `E${n}`, productName: 'Custom  Mug', sku: 'JD-9', quantity: 1, isRefund: n === 0, isCancel: n === 1, customStatus: 'Approval', address: '1 Main St' })));
// The links buyers landed on: only when a test gives them.
let ownLinks: Record<string, unknown>[] | null = null;
/** The visits its orders came by; every range asked for is noted. */
let ownVisits: Record<string, unknown>[] | null = null;
const visitAsks: string[] = [];
function ownAnswer(u: URL): Response {
  ownAsked.push(u);
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  if (ownVisits && u.pathname === '/v1/revenue-email') {
    const [a, b, page] = ['startDate', 'endDate', 'page'].map((k) => u.searchParams.get(k)!);
    visitAsks.push(`${a} ${b} ${page}`);
    const rows = ownVisits.filter((v) => String(v.orderCreatedAt).slice(0, 10) >= a && String(v.orderCreatedAt).slice(0, 10) <= b);
    return json({ data: { items: rows.slice(Number(page) - 1, Number(page)), totalPages: rows.length } });
  }
  if (ownLinks && /^\/v1\/sales(\/p[12])?$/.test(u.pathname)) {
    const page = Number(u.searchParams.get('page'));
    // Two people, one of them credited with nothing; one order a page.
    if (u.pathname === '/v1/sales') return json({ data: { items: [{ _id: 'p1', ordersCount: 2 }, { _id: 'p2', ordersCount: 0 }], totalPages: 1 } });
    if (u.pathname.endsWith('p2')) return json({}, 500);
    return json({ data: { items: ownLinks.slice(page - 1, page), totalPages: ownLinks.length } });
  }
  if (!/^\/(v1|other)\/(etsy-)?orders$/.test(u.pathname)) return json({ message: 'Cannot GET' }, 404);
  if (ownMode === 'badkey') return json({ statusCode: 401, message: 'x' }, 401);
  if (ownMode === 'odd') return json({ statusCode: 200, data: { rows: [] } });
  if (ownFlaky-- > 0) return json({ message: 'busy' }, 503);
  const q = u.searchParams;
  if (u.pathname.endsWith('/etsy-orders')) {
    if (ownMode === 'none') return json({ message: 'no' }, 403);
    const hit = OWN_ETSY.filter((r) => etDay(r.date) >= q.get('startDate')! && etDay(r.date) <= q.get('endDate')!);
    // Two pages whatever the limit: the reader must follow totalPages.
    const page = Number(q.get('page') ?? 1);
    return json({ data: { data: page === 1 ? hit.slice(0, 6) : hit.slice(6), totalPages: 2 } });
  }
  if (ownMode === 'none' || ownMode === 'nostores') return json({ message: 'no' }, 403);
  const from = q.get('startAt');
  const hit = from ? OWN_STORE.filter((r) => r.orderTime >= from && r.orderTime <= q.get('endAt')!) : [];
  return json({ data: { items: hit.slice(Number(q.get('skip') ?? 0)).slice(0, Number(q.get('take'))), totalItems: hit.length } });
}
globalThis.fetch = (async (input: string | URL, init: RequestInit) => {
  const url = String(input);
  if (url.startsWith('https://example.com/api/catalog/')) return new Response(JSON.stringify({ products: Object.entries(PAGES).filter(([id]) => id === '999' || new URL(url).searchParams.get('ids')!.split(',').includes(id)).map(([id, handle]) => ({ id: Number(id), handle, images: [{ src: `https://img.test/${id}-a.jpg` }, { src: 'javascript:1' }] })) }));
  if (url.startsWith('https://orders.test/')) return ownAnswer(new URL(url));
  const body = String(init.body);
  calls.push({ url, body, headers: init.headers as Record<string, string> });
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  if (url.endsWith('/admin/oauth/access_token')) return mode === 'notinstalled' ? new Response('<html>Oauth error app_not_installed</html>', { status: 400 }) : json({ access_token: 'day-token', scope: 'read_orders', expires_in: 86399 });
  if (mode === 'denied') return json({ errors: [{ message: 'Access denied for orders field.', extensions: { code: 'ACCESS_DENIED' } }], data: null });
  if (mode === 'protected') return json({ errors: [{ message: 'This app is not approved to access the Order object.', extensions: { code: 'ACCESS_DENIED' } }], data: { orders: null } });
  const { query, variables } = JSON.parse(body);
  if (mode === 'costly' && variables?.n > 20) return json({ errors: [{ message: 'Query cost is 1500', extensions: { code: 'MAX_COST_EXCEEDED' } }] });
  if (throttled-- > 0) return json({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] });
  return json({ data: gqlAnswer(query, variables ?? {}) });
}) as typeof fetch;

async function main() {
  const S = await import('../lib/sales/score');
  const { readSalesCsv, money } = await import('../lib/sales/csv');
  const X = await import('../lib/sales/shopify');

  // ---- scoring ----
  const last = '2026-12-21';
  const days = (recent: number, base: number, units = 1) => [...Array(35)].map((_, i) => ({ day: S.addDays(last, -i), orders: i < 7 ? recent : base, units: (i < 7 ? recent : base) * units, refunded: 0, revenue: 1 }));
  const g = (recent: number, base: number) => S.groupOf(S.weekOf(days(recent, base), S.addDays(last, -57), last), false);
  t('week: 7 days against 28, as a week', JSON.stringify(S.weekOf(days(3, 1), S.addDays(last, -57), last)).includes('"orders":21,"units":21,"revenue":7,"usual":7'), S.weekOf(days(3, 1), S.addDays(last, -57), last));
  t('group: rising, steady, fading', g(3, 1) === 'rising' && g(1, 1) === 'steady' && g(1, 4) === 'fading', [g(3, 1), g(1, 1), g(1, 4)]);
  const w = { orders: 3, units: 3, revenue: 0, usual: 1, allUnits: 7, refunded: 0 };
  t('group: 1 → 3 orders is too few to say', S.groupOf(w, false) === 'quiet');
  t('group: 4 → 6 is chance, not rising', S.groupOf({ ...w, orders: 6, usual: 4 }, false) === 'steady');
  t('group: new product, 0 → 5', S.groupOf({ ...w, orders: 5, usual: 0 }, false) === 'rising');
  t('group: one buyer of 40 is no trend', S.groupOf({ ...w, orders: 1, units: 40, allUnits: 40, usual: 0 }, false) === 'quiet');
  t('group: refunds and sold out first', S.groupOf({ ...w, orders: 30, allUnits: 30, refunded: 6 }, false) === 'refunds' && S.groupOf({ ...w, orders: 30 }, true) === 'out');
  const short = S.weekOf(days(3, 1), S.addDays(last, -12), last);
  t('week: too few days before → no usual, never rising', short.usual === null && S.groupOf(short, false) === 'steady', short);
  const half = S.weekOf(days(1, 1), S.addDays(last, -20), last);
  t('week: 14 days before are averaged over 14', half.usual === 7, half);
  t('suggest: rising until 2 videos, steady only with none', S.worthVideo('rising', 1) && !S.worthVideo('rising', 2) && S.worthVideo('steady', 0) && !S.worthVideo('steady', 1) && !S.worthVideo('out', 0) && !S.worthVideo('quiet', 0));
  t('cover: a hole starts again, an old file adds nothing', JSON.stringify([S.coverAfter({ first: '2026-11-01', last: '2026-11-10' }, '2026-12-01', last), S.coverAfter({ first: '2026-12-01', last }, '2026-10-01', '2026-10-09'), S.coverAfter({ first: '2026-12-01', last: '2026-12-10' }, '2026-12-11', last)]) === JSON.stringify([{ first: '2026-12-01', last }, { first: '2026-12-01', last }, { first: '2026-12-01', last }]));
  t('day: the shop’s own time zone', S.dayIn('America/New_York', new Date('2026-12-22T03:00:00Z')) === '2026-12-21');
  t('link: same page however reached', S.sameLink('https://www.shop.test/collections/all/products/P-1?variant=3') === S.sameLink('https://shop.test/products/p-1') && S.sameLink('https://www.etsy.com/listing/123/some-name') === 'etsy:123' && S.sameLink('nope') === null);

  // ---- CSV ----
  t('money: the ways it is written', [money('$1,234.50'), money('1.234.567 ₫'), money('12,5'), money('1,234'), money(''), money('1.234,50')].join() === '1234.5,1234567,12.5,1234,,1234.5', [money('$1,234.50'), money('1.234.567 ₫'), money('12,5'), money('1,234'), money(''), money('1.234,50')]);
  const etsy = readSalesCsv('Sale Date,Item Name,Buyer,Quantity,Price,Discount Amount,Listing ID,Order ID,SKU,Currency\n12/05/26,"Mug, blue",jane doe,2,10.00,1.00,555,A1,M-1,USD\n12/05/26,"Mug, blue",jane doe,1,10.00,0,555,A1,M-2,USD\n12/22/26,Mug,x,1,10,0,555,A9,M-1,USD\n', '2026-12-22');
  t('csv: Etsy, month first, one order of two rows, today left out', etsy.items.length === 1 && etsy.items[0].days[0].day === '2026-12-05' && etsy.items[0].days[0].orders === 1 && etsy.items[0].days[0].units === 3 && etsy.items[0].days[0].revenue === 29 && etsy.lastDay === '2026-12-05', etsy);
  t('csv: Etsy page link and SKUs; no buyer kept', etsy.items[0].link === 'https://www.etsy.com/listing/555' && etsy.items[0].skus.join() === 'M-1,M-2' && !JSON.stringify(etsy).includes('jane'));
  const vn = readSalesCsv('Ngày đặt hàng;Tên sản phẩm;Số lượng;Doanh thu;Trạng thái\n25/11/2026;Áo;1;250.000.000;Xong\n03/12/2026;Áo;1;100;Đã hủy\n', '2026-12-22');
  t('csv: Vietnamese headers, day first, cancelled left out', vn.items[0].days.length === 1 && vn.items[0].days[0].day === '2026-11-25' && vn.cancelled === 1 && vn.lastDay === '2026-12-03', vn);
  t('csv: 03/04 alone is asked about', (await fails(() => readSalesCsv('Date,Product,Quantity\n03/04/2026,A,1', '2026-12-22'), /two ways/)) === true && readSalesCsv('Date,Product,Quantity\n03/04/2026,A,1', '2026-12-22', 'dmy').firstDay === '2026-04-03');
  t('csv: missing columns are named', (await fails(() => readSalesCsv('Foo,Bar\n1,2', '2026-12-22'), /a date, a product name or SKU, a quantity/)) === true);

  // ---- Shopify ----
  t('store: names understood, other hosts refused', X.shopDomain('https://admin.shopify.com/store/My-Shop/orders') === 'my-shop.myshopify.com' && X.shopDomain('my-shop') === 'my-shop.myshopify.com' && (await fails(() => X.shopDomain('evil.com'), /myshopify/)) === true && (await fails(() => X.shopDomain('evil.com/x.myshopify.com'), /myshopify/)) === true);
  mode = 'notinstalled';
  t('check: app not installed is said', /not installed/.test((await X.saveShopify({ shop: 'my-shop', clientId: 'client-id-123', clientSecret: 'secret-SECRET-123' }))?.check?.error ?? ''));
  mode = 'denied';
  t('check: a missing scope is said', /read_orders and read_products/.test((await X.recheckShopify())?.check?.error ?? ''));
  mode = 'protected';
  t('check: protected customer data is said', /Protected customer data access/.test((await X.recheckShopify())?.check?.error ?? ''));
  mode = 'ok';
  const pub = await X.recheckShopify();
  t('check: works; the secret never comes back', pub?.check?.ok === true && !JSON.stringify(pub).includes('SECRET'), pub);
  const raw = readFileSync(path.join(process.env.BROWSER_PROFILES_DIR!, 'sales-settings.json'), 'utf8');
  t('file: sealed', raw.length > 50 && !/SECRET|client-id-123|my-shop/.test(raw));
  const tk = calls.find((c) => c.url.includes('oauth'))!;
  t('token: form with client_credentials, to the store', tk.url === 'https://my-shop.myshopify.com/admin/oauth/access_token' && tk.body.includes('grant_type=client_credentials'));
  t('token: kept for the day', calls.filter((c) => c.url.includes('oauth')).length === 2);
  throttled = 1;
  mode = 'costly';
  const read = await X.readShopifySales(X.readShopify()!, false, []);
  mode = 'ok';
  const p1 = read.items.find((i) => i.externalId.endsWith('/1'))!;
  const sum = (k: 'orders' | 'units' | 'revenue') => p1.days.reduce((a, d) => a + d[k], 0);
  t('read: too large asked smaller, throttled asked again; cancelled and test orders out', sum('orders') === 9 && sum('units') === 11 && sum('revenue') === 110, p1);
  t('read: an order’s further lines, tips left out', read.items.find((i) => i.externalId.endsWith('/2'))?.days[0].units === 1 && read.items.length === 4, read.items.map((i) => i.externalId));
  t('read: stock, sold out, deleted', p1.stock === 7 && !p1.soldOut && read.items.find((i) => i.externalId.endsWith('/2'))!.stock === null && read.items.find((i) => i.externalId.endsWith('/3'))!.soldOut && read.items.find((i) => i.externalId.endsWith('/9'))!.soldOut);
  t('read: no query names the customer', !calls.some((c) => /customer|email|address|phone/i.test(c.body)));

  // ---- own order system ----
  const N = await import('../lib/sales/ownSystem');
  const KEY = 'k'.repeat(28) + 'LAST';
  t('own: the title without its variant', N.productTitle('Team Jersey (Home) (Red / M)', 'Team Jersey (Home) Red / M') === 'Team Jersey (Home)' && N.productTitle('Cap (M)', null) === 'Cap (M)' && N.productTitle('Cap', 'Cap') === 'Cap');
  t('own: day starts in New York, winter and summer', N.startOf('America/New_York', '2026-12-21').toISOString() === '2026-12-21T05:00:00.000Z' && N.startOf('America/New_York', '2026-07-01').toISOString() === '2026-07-01T04:00:00.000Z');
  ownMode = 'badkey';
  await N.saveOwn({ address: 'https://orders.test/v1/', apiKey: KEY });
  t('own: a refused key is said', /refused the API key/.test(N.publicOwn()?.check?.error ?? ''));
  const refused = async (address: string) => fails(() => N.saveOwn({ address, apiKey: KEY }), /address/);
  t('own: only a full https address, http on this computer', (await refused('orders.test')) === true && (await refused('http://orders.test')) === true && (await refused('https://a:b@orders.test')) === true && N.cleanAddress('http://localhost:4000/api/') === 'http://localhost:4000/api' && N.publicOwn()?.address === 'https://orders.test/v1');
  ownMode = 'ok';
  await N.saveOwn({ address: 'https://orders.test/nowhere', apiKey: KEY });
  t('own: a wrong address is said as such', /no \/orders .*nowhere/.test(N.publicOwn()?.check?.error ?? ''), N.publicOwn());
  await N.saveOwn({ address: 'https://orders.test/v1/docs/', apiKey: KEY });
  t('own: the address of its docs page is taken as the API', N.publicOwn()?.address === 'https://orders.test/v1' && N.publicOwn()?.check?.ok === true);
  ownMode = 'none';
  await N.recheckOwn();
  t('own: no permission is said', N.publicOwn()?.check?.ok === false && /permission/.test(N.publicOwn()?.check?.error ?? ''));
  ownMode = 'nostores';
  await N.recheckOwn();
  ownAsked.length = 0;
  await N.readOwnSales(N.readOwn()!, '2099-01-01').catch(() => {});
  t('own: only what the key may read is asked for', N.publicOwn()?.check?.ok === true && !ownAsked.some((u) => u.pathname.endsWith('/v1/orders')));
  ownMode = 'ok';
  await N.recheckOwn();
  t('own: works, masked, and Shopify is still connected', N.publicOwn()?.check?.stores === true && !JSON.stringify(N.publicOwn()).includes(KEY) && Boolean(X.readShopify()));
  ownFlaky = 1;
  const nr = await N.readOwnSales(N.readOwn()!, null);
  const st = nr.shops.get('ST01')!;
  const jersey = st.find((i) => i.externalId === '77')!;
  t('own: every page read; resends and cancelled left out', jersey.days.reduce((a, d) => a + d.orders, 0) === 130 && jersey.title === 'Team Jersey (Home)', jersey);
  const cap = st.find((i) => i.externalId === '78')!;
  t('own: a refund of one of two', cap.days[0].units === 2 && cap.days[0].refunded === 1 && st.length === 2, cap);
  const mug = nr.shops.get('Etsy: MyShop')!;
  t('own: Etsy by title, two lines one order, pages followed', mug.length === 1 && mug[0].days[0].orders === 5 && mug[0].days[0].units === 10 && mug[0].days[0].refunded === 2, mug);
  t('own: nothing of the buyer kept', !/jane|Main St|example\.com/i.test(JSON.stringify([...nr.shops])));
  ownMode = 'odd';
  t('own: an unknown answer stops the read', (await fails(() => N.readOwnSales(N.readOwn()!, null), /does not know/)) === true);
  ownMode = 'ok';

  // ---- where buyers came from ----
  const { cleanLinkExtra, postLink, sourceOf, sourceOfVisit, videoTag } = await import('../lib/sales/sources');
  const RUN = '0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9';
  const from = (q: string) => sourceOf(`https://shop.test/products/x${q}`)?.source;
  t('source: by utm_source', from('?utm_source=TikTok') === 'tiktok' && from('?utm_source=youtube.com') === 'youtube' && from('?utm_source=ig') === 'instagram' && from('?utm_source=fb&utm_medium=paid') === 'facebook' && from('?utm_source=AmazonSES') === 'email' && from('?utm_source=chatgpt.com') === 'ai');
  const visit = (utmSource: string | null, x: Record<string, unknown> = {}) => sourceOfVisit({ utmSource, ...x }).source;
  t('source: search, organic and ads apart', visit('Google', { channel: 'search', utmMedium: 'organic' }) === 'google' && visit('google', { utmMedium: 'cpc' }) === 'google_ads' && visit('Bing') === 'bing' && visit('Yahoo') === 'yahoo' && visit('DuckDuckGo') === 'duckduckgo' && visit('Yahoo!') === 'yahoo' && visit('ecosia.org') === 'search' && visit('search.nortonsafesearch.com') === 'search' && from('?msclkid=1') === 'bing_ads' && from('?srsltid=1') === 'google');
  t('source: Gmail and Gemini are not Google', visit('Gmail') === 'email' && visit('mail.google.com') === 'email' && visit('mail.yahoo.com') === 'email' && visit('gemini.google.com') === 'ai');
  t('source: a visit without utm by its referrer, then its channel', visit(null, { referrer: 'Pinterest' }) === 'pinterest' && visit('direct', { referrer: 'N/A' }) === 'direct' && visit('direct', { referrer: 'https://www.bing.com/' }) === 'bing' && visit(null, { referrer: 'N/A', channel: 'direct' }) === 'direct' && visit(null) === 'unknown' && visit('sneaky.example') === 'other' && visit('fb', { referrer: 'Instagram' }) === 'facebook');
  t('source: names that hide in others', visit('t.co') === 'x' && visit('pinterest.com') === 'pinterest' && visit('AmazonSES') === 'email' && visit('AmazonSMS') === 'sms' && visit('KlaviyoSES') === 'email' && visit('reddit.com') === 'reddit' && visit('threads.net') === 'threads' && visit('klarna') === 'other');
  t('source: the video by the campaign of a visit', sourceOfVisit({ utmSource: 'youtube', utmCampaign: videoTag(RUN).toUpperCase() }).video === videoTag(RUN) && sourceOfVisit({ utmCampaign: 'v-12' }).video === '');
  t('source: by the click ids when not said', from('?ttclid=1') === 'tiktok' && from('?gclid=1&fbclid=1') === 'google_ads' && from('?fbclid=1') === 'facebook' && from('?utm_source=youtube&fbclid=1') === 'youtube' && from('') === 'unknown' && sourceOf(null) === null);
  const link = postLink('https://shop.test/products/x?variant=3', 'youtube', RUN, 'ref=anna');
  t('source: a posted link is read back with its video', JSON.stringify(sourceOf(link)) === JSON.stringify({ source: 'youtube', video: videoTag(RUN) }) && /variant=3/.test(link) && /ref=anna/.test(link), link);
  t('source: another utm_content is no video', sourceOf('https://a.b/?utm_content=v-12')?.video === '');
  t('source: what is added to links is checked', cleanLinkExtra(' ?ref=anna ') === 'ref=anna' && cleanLinkExtra('') === '' && (await fails(async () => cleanLinkExtra('anna'), /name=value/)) === true && (await fails(async () => cleanLinkExtra('utm_source=x'), /utm_/)) === true);
  const o = (id: string, x: Record<string, unknown> = {}) => ({ _id: id, name: id, created_at: '2026-12-10T04:30:00Z', page_url: link, line_items: [{ product_id: 77 }, { product_id: 77 }, { product_id: 78 }], ...x });
  const lines = N.countSources([o('a'), o('a'), o('b', { cancelled_at: 'x' }), o('c', { name: '#1-resend' }), o('d', { page_url: null }), o('e', { created_at: '2026-12-10T05:30:00Z' })], '2026-12-09', '2026-12-09');
  t('source: an order counts once a product, on its New York day; its first product carries the order', lines.length === 2 && lines.every((l) => l.day === '2026-12-09' && l.orders === 1) && lines.map((l) => l.firsts).join() === '1,0', lines);
  t('source: a system that does not tell is no failure', (await N.readOwnSources(N.readOwn()!)) === null);

  if (process.env.SALES_TEST_DB) await store();
  else console.log('     (store not checked: set SALES_TEST_DB to an empty database)');
  console.log(`\n${ok} ok, ${bad} failed`);
  process.exit(bad ? 1 : 0);
}

async function store() {
  const { migrateDb } = await import('../lib/db/migrate');
  await migrateDb({ backup: async () => 'none', withoutBackup: true, log: () => {} });
  const { ensureBrand, currentBrand } = await import('../lib/db/brand');
  await ensureBrand();
  const brand = (await currentBrand())!.id;
  const St = await import('../lib/sales/store');
  const { createProduct, deleteProduct, listProducts } = await import('../lib/products/store');
  const row = async (id: string, owner = true) => (await St.salesView(brand, owner)).rows.find((r) => r.title.startsWith(id));

  const lib2 = await createProduct(brand, { productName: 'Product 2 mine', link: 'https://www.shop.test/collections/x/products/p-2' }, null);
  await Promise.all([St.syncShopify(brand), St.syncShopify(brand)]);
  const a = await row('Product 1');
  t('db: read and scored; new product rising and suggested', a?.group === 'rising' && a.orders === 9 && a.suggested && a.stock === 7 && a.revenue?.[0].amount === 110, a);
  t('db: joined to the library by its page', (await row('Product 2 mine'))?.productId === lib2.id);
  await St.syncShopify(brand);
  refunded = true;
  await St.syncShopify(brand);
  t('db: read again counts nothing twice; a refund since is seen', (await row('Product 1'))?.orders === 9 && (await row('Product 1'))?.revenue?.[0].amount === 90, await row('Product 1'));
  t('db: members see no revenue', (await row('Product 1', false))?.revenue === null);

  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const csv = `Date,Product,SKU,Quantity,Total,Order ID\n${[2, 3, 4].map((n) => `${day(n)},Mug on Etsy,SKU-1,1,20,E${n}`).join('\n')}\n`;
  await St.importCsv(brand, 'Etsy', csv, 'auto');
  t('db: another shop is its own row until the product is in the library', (await St.salesView(brand, true)).rows.some((r) => r.title === 'Mug on Etsy'));
  const id = await St.toLibrary(brand, a!.itemIds, undefined, null);
  const both = await row('Product 1');
  t('db: in the library, both shops count together by SKU', both?.productId === id && both.shops.length === 2 && both.orders === 12 && both.usual === null, both);
  t('db: asked twice, one library product', (await St.toLibrary(brand, a!.itemIds, undefined, null)) === id && (await listProducts(brand)).length === 2);
  await St.importCsv(brand, 'etsy ', csv, 'auto');
  t('db: the same file again changes nothing', (await row('Product 1'))?.orders === 12 && (await St.salesView(brand, true)).shops.length === 2);

  const etsyItem = both!.itemIds.filter((x) => !a!.itemIds.includes(x));
  await St.linkItems(brand, etsyItem, null);
  await St.syncShopify(brand);
  t('db: a link cleared by hand stays cleared', (await row('Product 1'))?.shops.length === 1 && Boolean(await row('Mug on Etsy')));
  await St.hideItems(brand, a!.itemIds, true);
  t('db: Not now', (await row('Product 1'))?.suggested === false && (await row('Product 1'))?.hidden === true);
  await St.hideItems(brand, a!.itemIds, false);

  // Two videos made for it: enough for now.
  const { db } = await import('../lib/db');
  const sch = await import('../lib/db/schema');
  for (const n of [1, 2]) {
    const [run] = await db.insert(sch.runs).values({ brandId: brand, name: `v${n}`, script: '', characterStyleId: 'x', voiceId: 'x' }).returning();
    await db.insert(sch.socialProjects).values({ brandId: brand, name: `v${n}`, productName: 'product 1', referenceVideoUrl: 'x', durationS: 1, runId: run.id });
  }
  const seen = await row('Product 1');
  t('db: its recent videos are counted, then it is not suggested', seen?.videos === 2 && !seen.suggested, seen);

  mode = 'denied';
  const err = await fails(() => St.syncShopify(brand), /read_orders/);
  mode = 'ok';
  const after = await St.salesView(brand, true);
  t('db: a failed read keeps the numbers and says why', err === true && Boolean(after.shops.find((s) => s.source === 'shopify')?.error) && after.rows.length > 0);
  await deleteProduct(brand, id);
  t('db: library product deleted, its sales stay', (await row('Product 1'))?.productId === null);
  await St.removeShop(brand, after.shops.find((s) => s.source === 'csv')!.id);
  t('db: a shop removed takes its numbers', !(await row('Mug on Etsy')));
  // own: many shops, and a blank's SKU two designs share.
  await St.syncOwn(brand);
  const n1 = await St.salesView(brand, true);
  t('db: own system shops read; no revenue made up', n1.shops.filter((s) => s.source === 'own').length === 3 && n1.rows.find((r) => r.title === 'Team Jersey (Home)')?.group === 'rising' && n1.rows.find((r) => r.title === 'Team Jersey (Home)')?.revenue?.length === 0, n1.shops);
  ownAsked.length = 0;
  OWN_STORE.push(ownStore(300, { store: { name: 'ST03' }, product_id: 90, title: 'New shop hit', titleSearch: 'New shop hit' }));
  await St.syncOwn(brand);
  const n2 = await St.salesView(brand, true);
  t('db: read again only the last days, counts unchanged', ownAsked.length < 60 && n2.rows.find((r) => r.title === 'Team Jersey (Home)')?.orders === 130, ownAsked.length);
  t('db: a shop first seen later is known to have sold nothing before', n2.shops.find((s) => s.shop === 'ST03')?.firstDay === n1.shops.find((s) => s.shop === 'ST01')?.firstDay && n2.rows.find((r) => r.title === 'New shop hit')?.usual === 0, n2.shops);
  await St.importCsv(brand, 'Blanks', `Date,Product,SKU,Quantity\n${day(2)},Design A,TEE-M,1\n${day(2)},Design B,TEE-M,1\n`, 'auto');
  const blank = async (x: string) => (await St.salesView(brand, true)).rows.find((r) => r.title === x);
  await St.toLibrary(brand, (await blank('Design A'))!.itemIds, 'https://shop.test/products/design-a', null);
  t('db: a SKU two designs share joins nothing', (await blank('Design B'))?.productId === null);
  const old = (n: number) => `${day(60 + n)},Old hit,OLD-1,1`;
  await St.importCsv(brand, 'Old file', `Date,Product,SKU,Quantity\n${[1, 2, 3, 4, 5, 6].map(old).join('\n')}\n`, 'auto');
  t('db: an old file suggests nothing', (await blank('Old hit'))?.group === 'steady' && (await blank('Old hit'))?.suggested === false);
  const N = await import('../lib/sales/ownSystem');
  const rowOf = async (x: string) => (await St.salesView(brand, true)).rows.find((r) => r.title === x)!;
  t('db: no page to be found: the link is asked for', (await fails(() => rowOf('Refunded Cap').then((r) => St.toLibrary(brand, r.itemIds, undefined, null)), /paste its link/)) === true);
  await St.toLibrary(brand, (await rowOf('Team Jersey (Home)')).itemIds, undefined, null);
  t('db: its page is asked of its store', (await rowOf('Team Jersey (Home)')).link === 'https://example.com/products/home-jersey', await rowOf('Team Jersey (Home)'));
  t('db: with its photos, only real links', JSON.stringify((await rowOf('Team Jersey (Home)')).images) === '["https://img.test/77-a.jpg"]', (await rowOf('Team Jersey (Home)')).images);
  // Where buyers came from: the video's own link, posted on TikTok.
  {
    const { eq } = await import('drizzle-orm');
    const { postLink, videoTag } = await import('../lib/sales/sources');
    const [p1] = await db.select().from(sch.socialProjects).where(eq(sch.socialProjects.name, 'v1'));
    const jersey = (await rowOf('Team Jersey (Home)')).productId!;
    const { updateProduct, listProducts: lib, libraryMatch } = await import('../lib/products/store');
    await updateProduct(brand, jersey, { productName: 'Product 1' });
    t('db: a system without links offers none for a video', (await St.videoSales(brand, p1.runId!)).links.length === 0 && (await rowOf('Product 1')).sources.length === 0);
    const url = postLink('https://example.com/products/home-jersey', 'tiktok', p1.runId!);
    ownLinks = [
      { _id: 'L1', name: '#1', created_at: ago(2), page_url: url, line_items: [{ product_id: 77 }, { product_id: 78 }] },
      { _id: 'L2', name: '#2', created_at: ago(2), page_url: 'https://example.com/?utm_source=facebook', line_items: [{ product_id: 77 }] },
      { _id: 'L3', name: '#3', created_at: ago(2), page_url: url, line_items: [{ product_id: 12345 }] },
    ];
    await St.syncOwn(brand);
    await St.sourcesRead();
    await St.syncOwn(brand);
    await St.sourcesRead();
    t('db: sources by product, read twice counted once', JSON.stringify((await rowOf('Product 1')).sources.map((s) => [s.source, s.orders]).sort()) === '[["facebook",1],["tiktok",1]]', (await rowOf('Product 1')).sources);
    const vs = await St.videoSales(brand, p1.runId!);
    t('db: the video\'s orders and links, the order counted once', JSON.stringify(vs.orders) === '[{"source":"tiktok","orders":1}]' && vs.links.length === 4 && vs.links[0].url === url, vs);
    // Every order's visit, when the system keeps it: read instead of the credited links, the whole 30 days again.
    const v = (id: string, x: Record<string, unknown>) => ({ _id: id, orderId: id, orderCreatedAt: ago(3), store: { name: 'ST01' }, email: 'a@b.test', lineItems: [{ product_id: 77 }], ...x });
    ownVisits = [v('#1', { utmSource: 'youtube', utmCampaign: videoTag(p1.runId!), lineItems: [{ product_id: 77 }, { product_id: 78 }] }), v('#2', { utmSource: 'Bing', channel: 'search' }), v('#3', { utmSource: 'direct', referrer: 'N/A' }), v('#4', { orderCreatedAt: ago(20), utmSource: 'DuckDuckGo' }), v('#5-resend', { utmSource: 'Yahoo' })];
    await St.syncOwn(brand);
    await St.sourcesRead();
    const all = JSON.stringify((await St.salesView(brand, true)).sources.map((s) => [s.source, s.orders]).sort());
    t('db: every order by its visit, all products together', all === '[["bing",1],["direct",1],["duckduckgo",1],["youtube",1]]', all);
    t('db: the video by its campaign', JSON.stringify((await St.videoSales(brand, p1.runId!)).orders) === '[{"source":"youtube","orders":1}]');
    const span = () => [...new Set(visitAsks.map((x) => (Date.parse(x.split(' ')[1]) - Date.parse(x.split(' ')[0])) / 864e5))].join();
    t('db: the whole 30 days in one range, each page once', span() === '31' && new Set(visitAsks).size === visitAsks.length, visitAsks);
    t('db: said to know every order', N.publicOwn()?.sources === true && N.publicOwn()?.credited === false);
    visitAsks.length = 0;
    await St.syncOwn(brand);
    await St.sourcesRead();
    t('db: read again: the last days only, nothing lost or doubled', span() === '4' && JSON.stringify((await St.salesView(brand, true)).sources.map((s) => [s.source, s.orders]).sort()) === all, visitAsks);
    ownVisits = null;
    ownLinks = null;
    await St.syncOwn(brand);
    await St.sourcesRead();
    t('db: the numbers sold stay when links stop', (await rowOf('Product 1')).orders === 130 && !N.readOwn()?.read?.error);
    // Photos of our own on a library product.
    const pics = ['/generated/a1.jpg', '/generated/b2.jpg'];
    await updateProduct(brand, jersey, { photos: pics });
    t('db: own photos found by its page however written', JSON.stringify((await libraryMatch(brand, ['https://www.example.com/products/home-jersey?variant=1'])).photos) === JSON.stringify(pics) && (await libraryMatch(brand, [null, 'https://example.com/products/another'])).photos.length === 0);
    t('db: only photos stored here, 8 at most', (await fails(() => updateProduct(brand, jersey, { photos: ['https://x.test/a.jpg'] }), /Upload/)) === true && (await fails(() => updateProduct(brand, jersey, { photos: [...Array(9)].map((_, i) => `/generated/${i}.jpg`) }), /At most 8/)) === true);
    await updateProduct(brand, jersey, { facts: 'x' });
    t('db: changing something else keeps the photos', (await lib(brand)).find((p) => p.id === jersey)?.photos.length === 2);
    const { importProduct } = await import('../lib/social/batch');
    const item = { productName: 'Named', link: 'http://127.0.0.1:9/p', facts: null, photoLinks: [] };
    t('db: a page that cannot be read: own photos carry on, else it fails', (await importProduct(item, pics)).photos.length === 2 && (await importProduct(item).then(() => false, () => true)));
    await updateProduct(brand, jersey, { productName: 'Team Jersey (Home)' });
  }
  const at = (name: string) => ({ store: { name, storeUrl: 'example.com' } });
  OWN_STORE.push(ownStore(500, { ...at('ST03'), product_id: 90, title: 'New shop hit', titleSearch: 'New shop hit' }), ...[501, 502, 503].map((n) => ownStore(n, { ...at('ST02'), product_id: 91, title: 'Renamed hit', titleSearch: 'Renamed hit' })), ownStore(504, { ...at('ST02'), product_id: 92, title: 'New shop hit', titleSearch: 'New shop hit' }));
  await St.syncOwn(brand);
  const hit = await rowOf('Renamed hit');
  t('db: one design in two stores is one row, named where it sells most', hit.orders === 5 && hit.shops.join() === 'ST02,ST03' && hit.itemIds.length === 2 && hit.link === 'https://example.com/products/new-hit', hit);
  t('db: the same title on another page stays apart', (await rowOf('New shop hit')).orders === 1 && (await rowOf('New shop hit')).link === 'https://example.com/products/another');
  const hitId = await St.toLibrary(brand, [hit.itemIds[1]], undefined, null);
  t('db: in the library from one store, all its stores follow', (await St.salesView(brand, true)).rows.find((r) => r.productId === hitId)?.orders === 5);
  await St.linkItems(brand, hit.itemIds, null);
  t('db: said to be none of the library: apart again', (await rowOf('Renamed hit')).orders === 3);
  // Another system: the shops of the first keep their numbers and get no days of zeros.
  const lastOf = async (shop: string) => (await St.salesView(brand, true)).shops.find((s) => s.shop === shop)?.syncedAt;
  const st01 = await lastOf('ST01');
  const kept = OWN_STORE.splice(0);
  OWN_STORE.push(ownStore(400, { store: { name: 'NEW1' }, product_id: 95 }));
  await N.saveOwn({ address: 'https://orders.test/other', apiKey: 'k'.repeat(28) + 'LAST' });
  await St.syncOwn(brand);
  t('db: another system leaves the first one\'s shops alone', (await lastOf('ST01')) === st01 && Boolean(await lastOf('NEW1')));
  OWN_STORE.splice(0, OWN_STORE.length, ...kept);
  ownMode = 'badkey';
  t('db: own system failing: said, numbers kept, Shopify still read', (await fails(() => St.syncAll(brand), /order system refused/)) === true && /refused/.test((await St.salesView(brand, true)).ownError ?? '') && Boolean(await blank('Team Jersey (Home)')));
  ownMode = 'ok';
  t('db: unknown ids refused', (await fails(() => St.hideItems(brand, ['x'], true), /gone/)) === true && (await fails(() => St.removeShop(brand, 'x'), /gone/)) === true);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
