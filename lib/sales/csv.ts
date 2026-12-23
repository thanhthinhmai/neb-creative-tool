import { parseCsv } from '../social/importFile';
import { fold } from '../products/match';
import { type DayRow } from './score';

/**
 * A marketplace's sales file → sales per product per day (pure; scripts/check-sales.ts).
 * One row per item sold. Columns are found by their names (Etsy's "Sold Order
 * Items" as it is, or any file with a date, a product and a quantity); columns
 * about the buyer are never read.
 */

export interface SoldItem {
  externalId: string;
  title: string;
  link: string | null;
  images?: string[];
  skus: string[];
  days: DayRow[];
}
export interface SalesFile {
  items: SoldItem[];
  firstDay: string;
  lastDay: string;
  currency: string | null;
  /** Rows left out: cancelled, or with no product, date or quantity to read. */
  cancelled: number;
  unread: number;
}
export type DateOrder = 'auto' | 'mdy' | 'dmy';

const COLUMNS = {
  date: ['sale date', 'date', 'order date', 'created at', 'created time', 'order creation date', 'purchase date', 'order created time', 'ngay', 'ngay dat hang', 'ngay ban'],
  title: ['item name', 'product name', 'product', 'title', 'item title', 'listing title', 'lineitem name', 'ten san pham', 'san pham'],
  sku: ['sku', 'seller sku', 'lineitem sku', 'ma sku', 'sku san pham'],
  id: ['listing id', 'product id', 'item id', 'asin'],
  link: ['link', 'url', 'product link', 'listing url', 'link san pham'],
  qty: ['quantity', 'qty', 'units', 'units sold', 'lineitem quantity', 'quantity purchased', 'so luong'],
  total: ['item total', 'total', 'revenue', 'sales', 'sku subtotal after discount', 'doanh thu', 'thanh tien'],
  price: ['price', 'unit price', 'item price', 'lineitem price', 'don gia', 'gia'],
  discount: ['discount amount', 'lineitem discount'],
  order: ['order id', 'order number', 'order no', 'ma don hang'],
  status: ['order status', 'status', 'trang thai', 'trang thai don hang'],
  currency: ['currency', 'tien te'],
} as const;
type Column = keyof typeof COLUMNS;

/** "$1,234.50", "1.234.567 ₫", "12,5" → a number; null when there is none. */
export function money(raw: string | undefined): number | null {
  let t = (raw ?? '').replace(/[^\d.,-]/g, '');
  if (!/\d/.test(t)) return null;
  const comma = t.lastIndexOf(',');
  const dot = t.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) t = comma > dot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (comma >= 0) t = /^-?\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3}){2,}$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const valid = (y: number, m: number, d: number): string | null => {
  const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
};
const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?!\d)/;

/** Whether 03/04 is 3 April or March 4, from the dates of the whole file. */
function orderOf(dates: string[], asked: DateOrder, etsy: boolean): 'mdy' | 'dmy' {
  if (asked !== 'auto') return asked;
  let first = false;
  let second = false;
  let slashed = false;
  for (const d of dates) {
    const m = d.trim().match(SLASHED);
    if (!m) continue;
    slashed = true;
    if (Number(m[1]) > 12) first = true;
    if (Number(m[2]) > 12) second = true;
  }
  if (first && !second) return 'dmy';
  if (second && !first) return 'mdy';
  if (!slashed || etsy) return 'mdy';
  throw new Error('The dates can be read two ways (is 03/04 March 4 or 3 April?). Choose the date order and import again.');
}

function dayOf(raw: string, order: 'mdy' | 'dmy'): string | null {
  const t = raw.trim();
  const iso = t.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) return valid(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const m = t.match(SLASHED);
  if (m) {
    const y = Number(m[3]) + (m[3].length === 2 ? 2000 : 0);
    return order === 'mdy' ? valid(y, Number(m[1]), Number(m[2])) : valid(y, Number(m[2]), Number(m[1]));
  }
  // "Dec 21, 2026"
  if (!/[a-z]{3}/i.test(t)) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : valid(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** `today`: days from it on are not over yet, and are left out. */
export function readSalesCsv(text: string, today: string, asked: DateOrder = 'auto'): SalesFile {
  const rows = parseCsv(text.replace(/^\uFEFF/, '')).filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) throw new Error('The file has no rows: export it as CSV with its header line.');
  const head = rows[0].map((h) => fold(h).replace(/[_\s]+/g, ' ').trim());
  const at = {} as Record<Column, number>;
  for (const k of Object.keys(COLUMNS) as Column[]) at[k] = COLUMNS[k].map((name) => head.indexOf(name)).find((i) => i >= 0) ?? -1;
  const missing = [at.date < 0 && 'a date', at.title < 0 && at.sku < 0 && 'a product name or SKU', at.qty < 0 && 'a quantity'].filter(Boolean);
  if (missing.length) throw new Error(`No column for ${missing.join(', ')}. Name the columns Date, Product, SKU, Quantity, Total (found: ${rows[0].slice(0, 12).join(', ')}).`);
  const cell = (r: string[], k: Column) => (at[k] < 0 ? '' : (r[at[k]] ?? '').trim());
  const body = rows.slice(1);
  const order = orderOf(body.map((r) => cell(r, 'date')), asked, head.includes('listing id'));

  const items = new Map<string, { item: SoldItem; days: Map<string, DayRow & { ids: Set<string> }> }>();
  let cancelled = 0;
  let unread = 0;
  let firstDay = '';
  let lastDay = '';
  let currency: string | null = null;
  body.forEach((r, i) => {
    const day = dayOf(cell(r, 'date'), order);
    const units = money(cell(r, 'qty'));
    const sku = cell(r, 'sku');
    const title = cell(r, 'title') || sku;
    if (!day || !title || units === null || units <= 0) {
      unread++;
      return;
    }
    if (day >= today) return;
    // A cancelled order still says its day was covered.
    if (!firstDay || day < firstDay) firstDay = day;
    if (day > lastDay) lastDay = day;
    if (/cancel|huy|void/.test(fold(cell(r, 'status')))) {
      cancelled++;
      return;
    }
    currency ??= cell(r, 'currency').toUpperCase().slice(0, 3) || null;
    // Never the SKU: print-on-demand designs share their blank's.
    const externalId = (cell(r, 'id') || fold(title)).slice(0, 300);
    let it = items.get(externalId);
    if (!it) {
      const link = cell(r, 'link');
      const etsy = head.includes('listing id') && /^\d+$/.test(cell(r, 'id')) ? `https://www.etsy.com/listing/${cell(r, 'id')}` : null;
      it = { item: { externalId, title: title.slice(0, 300), link: /^https?:\/\//.test(link) ? link.slice(0, 1000) : etsy, skus: [], days: [] }, days: new Map() };
      items.set(externalId, it);
    }
    if (sku && !it.item.skus.includes(sku)) it.item.skus.push(sku);
    let d = it.days.get(day);
    if (!d) it.days.set(day, (d = { day, orders: 0, units: 0, refunded: 0, revenue: 0, ids: new Set() }));
    // Without an order number each row is taken as an order.
    d.ids.add(cell(r, 'order') || `row ${i}`);
    d.orders = d.ids.size;
    d.units += Math.round(units);
    d.revenue += money(cell(r, 'total')) ?? Math.max(0, (money(cell(r, 'price')) ?? 0) * units - Math.abs(money(cell(r, 'discount')) ?? 0));
  });
  if (!items.size) throw new Error(unread ? `None of the ${body.length} rows could be read: check the date and quantity columns.` : 'No sales before today in this file.');
  return {
    items: [...items.values()].map(({ item, days }) => ({ ...item, days: [...days.values()].map((d) => ({ day: d.day, orders: d.orders, units: d.units, refunded: d.refunded, revenue: d.revenue })) })),
    firstDay,
    lastDay,
    currency,
    cancelled,
    unread,
  };
}

