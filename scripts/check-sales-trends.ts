/** Checks lib/sales/trends.ts (pure): npx tsx scripts/check-sales-trends.ts */
import { keywordIdeas, kindOf, namesOf, ourKindFirst, planner, productsFor, readyPairs, suggestedRows, worthCopying } from '../lib/sales/trends';
import type { SalesRow } from '../lib/sales/store';
import type { TrendItem } from '../lib/trends/store';

let bad = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const row = (title: string, orders: number, group = 'rising') => ({ key: title, itemIds: [title], title, orders, group, productId: null }) as unknown as SalesRow;
const video = (id: string, title: string, score: number, more: Partial<TrendItem> = {}) => ({ id, title, score, url: id, platform: 'tiktok', from: 'term', handle: '@a', cloned: null, offered: [], thumbnailUrl: null, ...more }) as TrendItem;

const titles = [
  "Men's San Francisco 49ers 2026 Champions Vapor Limited Jersey - All Stitched",
  "Men's San Francisco 49ers Gold Rush Special Edition Jersey",
  'San Francisco 49ers 80th Anniversary Jersey',
  "Men's Los Angeles Dodgers 2026 Jersey",
  'Los Angeles Dodgers Special Edition Jersey',
  'Los Angeles Rams 2026 Jersey',
  'Los Angeles Rams Throwback Jersey',
  'Georgia Bulldogs Anniversary Patch (1992 - 2026) Vapor Jersey - Stitched',
  'Georgia Bulldogs 2026 Peach Bowl Jersey',
  'Custom Football Jersey for Women, Personalized',
  '49ers 2023 Patch Jersey V3',
];
eq('names', namesOf(titles), ['san francisco 49ers', 'san francisco 49ers', 'san francisco 49ers', 'los angeles dodgers', 'los angeles dodgers', 'los angeles rams', 'los angeles rams', 'georgia bulldogs', 'georgia bulldogs', '', 'san francisco 49ers']);
eq('kind past a bracket', kindOf(titles[7]), 'jersey');
eq('kind before "for"', kindOf(titles[9]), 'jersey');
eq('kind without a version', kindOf(titles[10]), 'jersey');
eq('no titles', namesOf([]), []);

const rows = titles.map((t, i) => row(t, 20 - i));
const p = planner(rows);
eq('short name', p.about('#49ers fans go wild', 0), 'name');
eq('a city two teams share is neither', p.about('Los Angeles jersey', 3), 'kind');
eq('an end of the name needs a product word', [p.about('dodgers win again', 3), p.about('dodgers jersey haul', 3)], [null, 'name']);
eq('only inside a longer word', p.about('#dodgersfan', 3), null);
eq('shows a product', [p.shows('Unboxing!'), p.shows('two jerseys'), p.shows('what a game')], [true, true, false]);

const suits = (title: string, look?: TrendItem['look']) => productsFor(rows, { title, look }, p).suits.map((r) => titles.indexOf(r.title));
const seen = (copy: boolean, product: string, name: string) => ({ copy, product, name, format: 'on a hanger', watched: 'ok', why: '' }) as TrendItem['look'];
eq('suits: same name, most orders first', suits('49ers jersey'), [0, 1, 2, 10]);
eq('suits: the design the title names first', suits('49ers gold rush jersey')[0], 1);
eq('suits: the name Claude saw', suits('so clean', seen(true, 'football jersey', 'Los Angeles Rams')), [5, 6]);
eq('suits: not a robe of the same team', suits('x', seen(true, 'robe', 'San Francisco 49ers')), []);
const any = productsFor(rows, { title: 'x', look: seen(true, 'jersey', 'Dallas Cowboys') }, p);
eq('no such name: every product, most orders first', [any.suits.length, any.others.length, any.others[0].title], [0, titles.length, titles[0]]);
const mixed = [row('Red Canvas Tote', 50), row('Blue Canvas Tote', 40), row('Oak Mug', 9), row('Pine Mug', 8), row('Gone Mug', 90, 'out'), row('Back Mug', 90, 'refunds'), row('Unsold Mug', 0)];
eq('others: the same kind first; sold out, sent back, unsold left out', productsFor(mixed, { title: 'mug unboxing' }).others.map((r) => r.title), ['Oak Mug', 'Pine Mug', 'Red Canvas Tote', 'Blue Canvas Tote']);
eq('at most five suit, the rest stay in the list', (() => { const r = ['Black', 'White', 'Red', 'Blue', 'Gold', '2026', 'Retro', 'Throwback'].map((x) => row(`Dallas Cowboys ${x} Jersey`, 9)); const x = productsFor(r, { title: 'dallas cowboys jersey' }); return [x.suits.length, x.others.length]; })(), [5, 3]);
eq('worth copying by title until Claude looked', worthCopying([video('a', '49ers fans', 9), video('b', 'jersey haul', 5)], p).map((t) => t.id), ['b']);
eq('then only its yes', worthCopying([video('a', 'x', 9, { look: seen(true, 'jersey', '') }), video('b', 'jersey haul', 5), video('c', 'x', 5, { look: seen(false, '', '') })], p).map((t) => t.id), ['a']);
const order = (r: SalesRow[]) => ourKindFirst([video('shoes', 'x', 9, { look: seen(true, 'sneakers', 'Los Angeles Dodgers') }), video('other', 'x', 5, { look: seen(true, 'jersey', 'FC Barcelona') }), video('ours', 'x', 3, { look: seen(true, 'jersey', 'San Francisco 49ers') })], r).map((t) => t.id);
eq('a kind that sells first, then the score', order(rows), ['other', 'ours', 'shoes']);
eq('nothing sells: the order stays', [order([]), order(rows.map((r) => ({ ...r, orders: 0 })))], [['shoes', 'other', 'ours'], ['shoes', 'other', 'ours']]);
eq('one design of each name', suggestedRows(rows.map((r) => ({ ...r, suggested: true })), p), [titles[0], titles[3], titles[5], titles[7], titles[9]]);

{
  const r = [row('San Francisco 49ers Gold Jersey', 40), row('San Francisco 49ers Red Jersey', 30), row('Georgia Bulldogs Red Jersey', 20), row('Georgia Bulldogs Black Jersey', 9), row('Dallas Cowboys Blue Jersey', 2), row('Dallas Cowboys White Jersey', 1)].map((x) => ({ ...x, videos: 0, hidden: false }));
  const j = (id: string, name: string, more: Partial<TrendItem> = {}) => video(id, 'x', 5, { look: seen(true, 'jersey', name), ...more });
  const get = (t: TrendItem[], rs = r) => readyPairs(t, rs, planner(rs)).map((x) => `${x.id}:${x.title}`);
  const all = [j('spain', 'FC Barcelona'), j('niners', 'San Francisco 49ers'), j('niners2', 'San Francisco 49ers'), j('dallas', 'Dallas Cowboys'), video('cap', 'x', 5, { look: seen(true, 'cap', 'Georgia Bulldogs') })];
  eq('pairs: its own name first, then one of its kind; one a name, no slow seller', get(all), ['niners:San Francisco 49ers Gold Jersey', 'spain:Georgia Bulldogs Red Jersey']);
  const w = (watched: 'ok' | 'bad' | null) => j(`w-${watched}`, 'San Francisco 49ers', { look: { ...seen(true, 'jersey', 'San Francisco 49ers')!, watched } });
  eq('pairs: only a video seen whole and found good', [get([w('bad'), w(null)]), get([w('bad'), w(null), w('ok')])], [[], ['w-ok:San Francisco 49ers Gold Jersey']]);
  eq('worth copying: a bad one is out, one not watched yet stays', worthCopying([w('bad'), w(null), w('ok')], planner(r)).map((t) => t.id), ['w-null', 'w-ok']);
  eq('pairs: the next in line, to watch', readyPairs([w('bad'), w(null)], r, planner(r), 5, (t) => t.look?.watched !== 'bad').map((x) => x.id), ['w-null']);
  eq('pairs: a cloned or offered video is out', get([j('a', 'San Francisco 49ers', { cloned: { projectId: 'p', name: 'n' } as TrendItem['cloned'] }), j('b', 'San Francisco 49ers', { offered: ['s'] })]), []);
  eq('pairs: a product put off or with two videos gives way', get([j('niners', 'San Francisco 49ers')], r.map((x, i) => (i ? x : { ...x, hidden: true }))).concat(get([j('niners', 'San Francisco 49ers')], r.map((x, i) => (i ? x : { ...x, videos: 2 })))), ['niners:San Francisco 49ers Red Jersey', 'niners:San Francisco 49ers Red Jersey']);
}

const k = keywordIdeas(rows, [{ id: '1', term: '49ers jersey' }, { id: '2', term: 'yankees jersey' }, { id: '3', term: 'jersey unboxing' }], p);
eq('keywords: what sells and is not covered', k.ideas.map((x) => x.term), ['los angeles dodgers jersey', 'los angeles rams jersey', 'georgia bulldogs jersey']);
eq('stale: only a name nothing sells for', k.stale, [{ id: '2', term: 'yankees jersey', orders: 0 }]);
eq('enough followed: none', keywordIdeas(rows, Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, term: `unboxing ${i}` })), p).ideas, []);
console.log(bad ? `${bad} failed` : 'all passed');
process.exit(bad ? 1 : 0);
