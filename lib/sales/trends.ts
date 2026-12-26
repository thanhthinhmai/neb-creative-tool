import { fold } from '../products/match';
import type { SalesRow } from './store';
import type { TrendItem } from '../trends/store';

/**
 * Best sellers × Trends (pure; scripts/check-sales-trends.ts): which products that
 * sell suit a rising video, and which keywords would find more. Read from the words of the
 * titles alone: the names (a team, a brand, a character) come from the shop's own
 * product titles, no list of them is kept here. Which videos show a product at all is what
 * Claude saw on their covers (lib/trends/look.ts); before it looked, a guess from the title.
 */

/** Suggested keywords stop when this many are followed: each is paid for every day. */
export const KEYWORDS_ENOUGH = 10;
/** Where a suggested keyword is searched: one credit each, at every search. */
export const KEYWORD_PLATFORMS = ['tiktok', 'instagram'] as const;
const MAX_KEYWORDS = 5;
/** Products put on top for a video. */
const SUIT = 5;
/** Fewer orders than this in 7 days: not worth a paid keyword (as score.ts: too few to say). */
const SELLS = 5;

export interface KeywordIdea {
  term: string;
  orders: number;
  products: number;
}

const words = (s: string) => fold(s).replace(/['’]s\b/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
const one = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** Words that open or follow a name in a product title and are no part of it. */
const PLAIN = new Set(
  ('men women mens womens man woman kid kids youth boy girl boys girls baby toddler adult unisex family custom customized personalized personalised vintage retro the a an for with and of in on to is it by at x ' +
    'special edition limited official premium classic gold black white red blue green pink grey gray patch all anniversary throwback championship champions home away ' +
    'football baseball basketball hockey soccer lacrosse tennis christmas halloween holiday authentic embroidered handmade wooden satin funny cute gift only').split(' '),
);
const plain = (w: string) => PLAIN.has(w) || /^v?\d{1,4}$/.test(w) || w.length < 2;

/** What a title says a video is about a product: worn, shown, opened, sold. English and Spanish. */
const SHOWS = new Set(
  ('unboxing unbox haul review quality stitched embroidered embroidery patch merch outfit ootd fit fits fashion tryon wearing drip sale discount shop store collection collab edition custom drop restock available disponible precio envios camiseta camisetas gorra').split(' '),
);

/** The part of a title that names the product: brackets left out, before " - ", a comma, "for" and "with". */
const head = (title: string) => title.replace(/\([^)]*\)/g, ' ').split(/\s[-–—|]\s|,/)[0].split(/\s(?:for|with)\s/i)[0];

/** What it is: the last word of that part ("… Vapor Limited Jersey" → jersey). */
export function kindOf(title: string): string {
  return words(head(title)).filter((w) => !/^v?\d+$/.test(w)).pop() ?? '';
}

/**
 * The name each title is about. Titles are read from their first word that is not plain:
 * the name goes on while the next word is nearly always a word of a name too ("San Francisco"
 * is always followed by 49ers, "49ers" by all sorts), so names of any length come out.
 */
export function namesOf(titles: string[]): string[] {
  const lists = titles.map((t) => {
    const w = words(head(t));
    const from = w.findIndex((x) => !plain(x));
    return from < 0 ? [] : w.slice(from);
  });
  const next = new Map<string, Map<string, number>>();
  for (const w of lists)
    for (let n = 1; n <= Math.min(w.length, 4); n++) {
      const p = w.slice(0, n).join(' ');
      const m = next.get(p) ?? new Map<string, number>();
      m.set(w[n] ?? '', (m.get(w[n] ?? '') ?? 0) + 1);
      next.set(p, m);
    }
  const kinds = new Set(titles.map(kindOf));
  // "… GTA VI" after many names is a theme, not a word of a name.
  const before = new Map<string, Set<string>>();
  for (const w of lists) w.forEach((x, n) => n && before.set(x, (before.get(x) ?? new Set()).add(w[n - 1])));
  const own = lists.map((w) => {
    if (!w.length || kinds.has(w[0])) return '';
    let n = 1;
    while (n < Math.min(w.length, 4)) {
      if (plain(w[n]) || kinds.has(w[n]) || (n > 1 && before.get(w[n])!.size > 2)) break;
      const after = [...next.get(w.slice(0, n).join(' '))!];
      const all = after.reduce((s, [, c]) => s + c, 0);
      const ends = after.reduce((s, [x, c]) => s + (!x || plain(x) || kinds.has(x) ? c : 0), 0);
      if (ends / all > 0.15) break;
      n++;
    }
    return w.slice(0, n).join(' ');
  });
  // "Outkast x Georgia Bulldogs" is about the name more products have.
  const count = new Map<string, number>();
  for (const s of own) if (s) count.set(s, (count.get(s) ?? 0) + 1);
  const known = [...count].filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1]);
  // "49ers" is "San Francisco 49ers" when only one longer name ends so.
  const whole = (s: string) => {
    const longer = known.filter(([k]) => k.endsWith(` ${s}`));
    return longer.length === 1 ? longer[0][0] : s;
  };
  return titles.map((t, i) => {
    if ((count.get(own[i]) ?? 0) > 1) return whole(own[i]);
    const text = ` ${words(t).join(' ')} `;
    return whole(known.find(([s]) => text.includes(` ${s} `))?.[0] ?? own[i]);
  });
}

/**
 * How people write a name: whole, or by one end of it when no other name of the shop has
 * that end ("49ers", but not "Miami", which is the Heat and the Hurricanes).
 */
function shortsOf(name: string, all: string[], several: boolean): { sure: string[]; loose: string[] } {
  const w = name.split(' ');
  if (w.length === 1) return { sure: [], loose: [name] };
  // One product's title may start with anything: only the whole of it counts.
  if (!several) return { sure: [name], loose: [] };
  const others = all.filter((x) => x !== name).map((x) => ` ${x} `);
  const free = (s: string) => !others.some((o) => o.includes(` ${s} `));
  const last = w[w.length - 1];
  const first = w.slice(0, -1).join(' ');
  const loose = [last, first, w[0], w.slice(0, 2).join(' ')].filter((s) => s.length > 2 && free(s));
  // A word with a digit, like 49ers, is nothing else.
  return { sure: [name, ...loose.filter((s) => /\d/.test(s))], loose: [...new Set(loose)] };
}

const has = (text: string, s: string) => text.includes(` ${s} `);

export interface Planner {
  names: string[];
  kinds: string[];
  /** Is this text about row i: by its name, only by its kind, or not. */
  about(text: string, i: number): 'name' | 'kind' | null;
  /** Its title says it shows a product. */
  shows(text: string): boolean;
}

export function planner(rows: Pick<SalesRow, 'title'>[]): Planner {
  const names = namesOf(rows.map((r) => r.title));
  const kinds = rows.map((r) => one(kindOf(r.title)));
  const all = [...new Set(names.filter(Boolean))];
  const shorts = new Map(all.map((n) => [n, shortsOf(n, all, names.filter((x) => x === n).length > 1)]));
  // A kind counts when several products are one; else any last word of a title would.
  const count = new Map<string, number>();
  for (const k of kinds) if (k) count.set(k, (count.get(k) ?? 0) + 1);
  const real = new Set([...count].filter(([, c]) => c > 1).map(([k]) => k));
  const read = new Map<string, { text: string; ones: Set<string>; shows: boolean }>();
  const of = (text: string) => {
    let t = read.get(text);
    if (!t) {
      const w = words(text);
      read.set(text, (t = { text: ` ${w.join(' ')} `, ones: new Set(w.map(one)), shows: w.some((x) => SHOWS.has(x) || real.has(one(x))) }));
    }
    return t;
  };
  const shows = (text: string) => of(text).shows;
  return {
    names,
    kinds,
    shows,
    about(text, i) {
      const t = of(text);
      const s = shorts.get(names[i]);
      if (s && (s.sure.some((x) => has(t.text, x)) || (t.shows && s.loose.some((x) => has(t.text, x))))) return 'name';
      return kinds[i] && real.has(kinds[i]) && t.ones.has(kinds[i]) ? 'kind' : null;
    },
  };
}

const titleWords = (title: string) => [...new Set(words(title).filter((w) => !plain(w)))];
const shared = (mine: string[], w: Set<string>) => mine.filter((x) => w.has(x)).length;

/** Videos worth copying: a product is what they show. Once Claude looked at some, only those it said yes to, less those that turned out bad when it saw all of it. */
export function worthCopying(trends: TrendItem[], p: Planner): TrendItem[] {
  const looked = trends.some((t) => t.look);
  return trends.filter((t) => (looked ? t.look?.copy && t.look.watched !== 'bad' : p.shows(t.title)));
}

/** Is a video about row i: the same name on the same kind of product, only the same kind, or neither. */
function matchOf(t: VideoSeen, i: number, p: Planner): 'name' | 'kind' | null {
  if (!t.look) return p.about(t.title, i);
  // A robe or a cap of the same team is made of other shots than a jersey.
  if (!p.kinds[i] || one(words(t.look.product).pop() ?? '') !== p.kinds[i]) return null;
  return p.about(`${t.look.name || t.title} ${p.kinds[i]}`, i);
}

const sells = (r: SalesRow) => r.orders > 0 && r.group !== 'out' && r.group !== 'refunds';

/** Videos of a kind of product that sells first (a jersey before sneakers, for a shop of jerseys); within each part the order stays. */
export function ourKindFirst(trends: TrendItem[], rows: SalesRow[], p = planner(rows)): TrendItem[] {
  const ours = new Set(trends.filter((t) => rows.some((r, i) => sells(r) && matchOf(t, i, p))));
  return [...trends.filter((t) => ours.has(t)), ...trends.filter((t) => !ours.has(t))];
}

/** What is known of a video a product is picked for. */
export type VideoSeen = Pick<TrendItem, 'title'> & Partial<Pick<TrendItem, 'look'>>;

/**
 * The products that sell, to pick one for a video. suits: the same name on the same kind of
 * product, the design its title names first ("80th anniversary"), then most orders. others: all
 * the rest, the same kind first, then most orders. Sold out, sent back or not sold: left out.
 */
export function productsFor(rows: SalesRow[], video: VideoSeen, p = planner(rows)): { suits: SalesRow[]; others: SalesRow[] } {
  const w = new Set(words(video.title));
  const all = rows
    .map((r, i) => ({ r, m: matchOf(video, i, p), n: shared(titleWords(r.title), w) }))
    .filter(({ r }) => sells(r))
    .sort((a, b) => b.r.orders - a.r.orders);
  const suits = all.filter((x) => x.m === 'name').sort((a, b) => b.n - a.n).slice(0, SUIT);
  const others = all.filter((x) => !suits.includes(x)).sort((a, b) => Number(Boolean(b.m)) - Number(Boolean(a.m)));
  return { suits: suits.map((x) => x.r), others: others.map((x) => x.r) };
}

/** A rising video and the best seller to clone it for. */
export interface ReadyPair {
  /** Of the video (TrendItem). */
  id: string;
  itemIds: string[];
  title: string;
  orders: number;
}

/**
 * Videos ready to clone, each with a best seller: first those showing the same name on the same
 * kind of product, then, for the places left, any of that kind (a jersey video for a jersey). One
 * a video and one a name. Left out: a video cloned or offered already, a product with few orders,
 * put off ("Not now") or with enough new videos. `trends`: those worth copying, best first.
 * `may`: by default only videos Claude saw all of and found good (lib/sales/watch.ts).
 */
export function readyPairs(trends: TrendItem[], rows: SalesRow[], p = planner(rows), many = 3, may: (t: TrendItem) => boolean = (t) => t.look?.watched === 'ok'): ReadyPair[] {
  const out: ReadyPair[] = [];
  const names = new Set<string>();
  const at = new Map(rows.map((r, i) => [r.key, i]));
  const nameOf = (r: SalesRow) => p.names[at.get(r.key)!] || r.key;
  const good = (r: SalesRow) => r.orders >= SELLS && !r.hidden && r.videos < 2 && !names.has(nameOf(r));
  const free = trends.filter((t) => !t.cloned && !t.offered.length && may(t));
  const take = (t: TrendItem, r: SalesRow | undefined) => {
    if (!r || out.length >= many || out.some((x) => x.id === t.id)) return;
    names.add(nameOf(r));
    out.push({ id: t.id, itemIds: r.itemIds, title: r.title, orders: r.orders });
  };
  for (const t of free) take(t, productsFor(rows, t, p).suits.find(good));
  for (const t of free) take(t, productsFor(rows, t, p).others.find((r) => good(r) && matchOf(t, at.get(r.key)!, p) === 'kind'));
  return out;
}

/** The rows to suggest, best first: one design of each name, so that one team does not take every place. */
export function suggestedRows(rows: SalesRow[], p = planner(rows), many = 6): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  rows.forEach((r, i) => {
    const name = p.names[i] || r.key;
    if (!r.suggested || seen.has(name) || out.length >= many) return;
    seen.add(name);
    out.push(r.key);
  });
  return out;
}

/** Keywords worth following (names that sell and no keyword covers), and followed ones whose name stopped selling. */
export function keywordIdeas(rows: SalesRow[], followed: { id: string; term: string }[], p = planner(rows)): { ideas: KeywordIdea[]; stale: { id: string; term: string; orders: number }[] } {
  const by = new Map<string, { orders: number; products: number; i: number; kinds: Map<string, number> }>();
  rows.forEach((r, i) => {
    if (!p.names[i]) return;
    const e = by.get(p.names[i]) ?? { orders: 0, products: 0, i, kinds: new Map<string, number>() };
    // Sold out or sent back: nothing to make videos for.
    if (r.group !== 'out' && r.group !== 'refunds') {
      e.orders += r.orders;
      if (r.orders) e.products++;
      e.kinds.set(p.kinds[i], (e.kinds.get(p.kinds[i]) ?? 0) + r.orders);
    }
    by.set(p.names[i], e);
  });
  const kindFor = (e: { kinds: Map<string, number> }) => [...e.kinds].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  // "#49ers" and "49ers jersey" both cover the name; a kind word is added so a loose form counts.
  const covers = (term: string, i: number) => p.about(`${term} ${p.kinds[i]}`, i) === 'name';
  const all = [...by]
    .filter(([, e]) => e.orders >= SELLS && !followed.some((f) => covers(f.term, e.i)))
    .sort((a, b) => b[1].orders - a[1].orders)
    .map(([name, e]) => ({ name, term: [name, name.split(' ').includes(kindFor(e)) ? '' : kindFor(e)].filter(Boolean).join(' '), orders: e.orders, products: e.products }));
  const room = Math.max(0, KEYWORDS_ENOUGH - followed.length);
  const ideas = all.slice(0, Math.min(MAX_KEYWORDS, room)).map(({ term, orders, products }) => ({ term, orders, products }));
  const titles = rows.filter((r) => r.orders).map((r) => new Set(words(r.title)));
  const stale = followed.flatMap((f) => {
    const mine = [...by].filter(([, e]) => covers(f.term, e.i));
    const orders = mine.reduce((s, [, e]) => s + e.orders, 0);
    if (mine.length) return orders < SELLS ? [{ id: f.id, term: f.term, orders }] : [];
    // Not a name of the shop: a word no title has, that is not just "jersey" or "unboxing".
    const own = words(f.term).filter((w) => !plain(w) && !SHOWS.has(w) && !p.kinds.includes(one(w)));
    return own.length && !titles.some((t) => own.every((w) => t.has(w))) ? [{ id: f.id, term: f.term, orders: 0 }] : [];
  });
  return { ideas, stale };
}
