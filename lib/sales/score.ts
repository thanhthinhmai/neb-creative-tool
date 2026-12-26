/**
 * Which products deserve a video, from what they sold (pure; scripts/check-sales.ts).
 *
 * Counted in orders, not units: one buyer taking 40 is not a trend. The last 7
 * full days are set against the product's usual week (the 28 days before), and a
 * change counts only when it is bigger than chance on so few orders: 1 → 3 is
 * not "+200%".
 */

export const RECENT_DAYS = 7;
export const BASE_DAYS = 28;
/** Fewer days than this before the last 7: there is no "usual" to compare with. */
export const MIN_BASE_DAYS = 14;
/** Orders in a week below which a product says nothing. */
export const MIN_ORDERS = 5;
/** Refunded share that stops a product being suggested, once enough units were sold. */
export const REFUND_SHARE = 0.2;
export const REFUND_MIN_UNITS = 10;

export type SalesGroup = 'rising' | 'steady' | 'fading' | 'refunds' | 'out' | 'quiet';

export interface DayRow {
  /** "2026-12-21" */
  day: string;
  orders: number;
  units: number;
  refunded: number;
  revenue: number;
}

export interface Week {
  /** The last 7 full days. */
  orders: number;
  units: number;
  revenue: number;
  /** Orders in a usual week before that; null = too few days read to know. */
  usual: number | null;
  /** Over both spans together. */
  allUnits: number;
  refunded: number;
}

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The day a moment falls on in a time zone. */
export function dayIn(tz: string, at: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** One product in one shop, whose full days `first`…`last` were read. */
export function weekOf(rows: DayRow[], first: string, last: string): Week {
  const recentFrom = addDays(last, -(RECENT_DAYS - 1));
  const baseFrom = [addDays(recentFrom, -BASE_DAYS), first].sort()[1];
  const baseDays = daysBetween(baseFrom, recentFrom);
  const w: Week = { orders: 0, units: 0, revenue: 0, usual: null, allUnits: 0, refunded: 0 };
  let base = 0;
  for (const r of rows) {
    if (r.day > last || r.day < baseFrom) continue;
    w.allUnits += r.units;
    w.refunded += r.refunded;
    if (r.day >= recentFrom) {
      w.orders += r.orders;
      w.units += r.units;
      w.revenue += r.revenue;
    } else base += r.orders;
  }
  if (baseDays >= MIN_BASE_DAYS) w.usual = (base / baseDays) * 7;
  return w;
}

/** The same product in several shops. A shop with no usual week leaves the sum without one. */
export function addWeeks(list: Week[]): Week {
  return list.reduce((a, b) => ({
    orders: a.orders + b.orders,
    units: a.units + b.units,
    revenue: a.revenue + b.revenue,
    usual: a.usual === null || b.usual === null ? null : a.usual + b.usual,
    allUnits: a.allUnits + b.allUnits,
    refunded: a.refunded + b.refunded,
  }));
}

/** Bigger than what chance alone does to a weekly count (about two standard deviations). */
const real = (now: number, usual: number) => Math.abs(now - usual) >= 2 * Math.sqrt(Math.max(usual, 1));

export function groupOf(w: Week, soldOut: boolean): SalesGroup {
  if (soldOut) return 'out';
  if (w.allUnits >= REFUND_MIN_UNITS && w.refunded / w.allUnits >= REFUND_SHARE) return 'refunds';
  if (w.usual !== null) {
    if (w.orders >= MIN_ORDERS && w.orders >= 1.5 * w.usual && real(w.orders, w.usual)) return 'rising';
    if (w.usual >= MIN_ORDERS && w.orders <= 0.5 * w.usual && real(w.orders, w.usual)) return 'fading';
  }
  return w.orders >= MIN_ORDERS ? 'steady' : 'quiet';
}

/** Worth suggesting: rising until it has two new videos; steady or fading when it has none. */
export function worthVideo(group: SalesGroup, recentVideos: number): boolean {
  if (group === 'rising') return recentVideos < 2;
  return (group === 'steady' || group === 'fading') && recentVideos === 0;
}

const ORDER: SalesGroup[] = ['rising', 'steady', 'fading', 'quiet', 'refunds', 'out'];
export function byWorth(a: { group: SalesGroup; orders: number }, b: { group: SalesGroup; orders: number }): number {
  return ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || b.orders - a.orders;
}

/** One product's page, however it was reached: no www, query or collection path; an Etsy listing by its number. */
export function sameLink(link: string | null | undefined): string | null {
  if (!link) return null;
  try {
    const u = new URL(link);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const etsy = /(^|\.)etsy\.com$/.test(host) && u.pathname.match(/\/listing\/(\d+)/);
    if (etsy) return `etsy:${etsy[1]}`;
    const shop = u.pathname.match(/\/products\/([^/]+)/);
    // A page told apart only by its query keeps it.
    return shop ? `${host}/products/${decodeURIComponent(shop[1]).toLowerCase()}` : `${host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return null;
  }
}

/** The run of days read without a hole, after one more read: a hole would look like days that sold nothing. */
export function coverAfter(had: { first: string | null; last: string | null }, first: string, last: string): { first: string; last: string } {
  if (!had.first || !had.last) return { first, last };
  // Newer with a hole between: only the new days count. Older with a hole: they add nothing.
  if (first > addDays(had.last, 1)) return { first, last };
  if (last < addDays(had.first, -1)) return { first: had.first, last: had.last };
  return { first: first < had.first ? first : had.first, last: last > had.last ? last : had.last };
}
