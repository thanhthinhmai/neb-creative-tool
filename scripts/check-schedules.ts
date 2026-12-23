// npm run check:schedules — lib/schedules/when.ts and types.ts (pure): next run times across days, weekdays and time zones, cleaning what a person types, products in turn.
import { cleanTiming, describeTiming, nextRun, zoned } from '../lib/schedules/when';
import { cleanConfig, inTurn } from '../lib/schedules/types';
import { mostReady } from '../lib/schedules/ready';
import { allowance } from '../lib/schedules/limits';
import { cleanPause, firstRun, startOfDay } from '../lib/schedules/when';
import { assignProducts, matchProduct, tagHits } from '../lib/products/match';
import { cleanTags } from '../lib/products/store';

let ok = 0;
let bad = 0;
const t = (name: string, cond: boolean, extra?: unknown) => {
  console.log(cond ? 'OK  ' : 'FAIL', name, cond || extra === undefined ? '' : JSON.stringify(extra));
  if (cond) ok++;
  else bad++;
};
const throws = (f: () => unknown, re: RegExp) => {
  try {
    f();
    return false;
  } catch (e) {
    return re.test((e as Error).message);
  }
};
const iso = (d: Date) => d.toISOString();
const VN = 'Asia/Ho_Chi_Minh'; // UTC+7, no clock changes
const NY = 'America/New_York';

t('zoned: 08:00 in Vietnam is 01:00 UTC', iso(zoned(2026, 12, 18, 8, 0, VN)) === '2026-12-18T01:00:00.000Z');
t('zoned: winter New York is UTC-5', iso(zoned(2026, 12, 18, 8, 0, NY)) === '2026-12-18T13:00:00.000Z');
t('zoned: summer New York is UTC-4', iso(zoned(2026, 7, 1, 8, 0, NY)) === '2026-07-01T12:00:00.000Z');

const daily = cleanTiming({ mode: 'times', times: ['20:00', '08:00'], tz: VN }, 'UTC');
t('times sorted, every day', JSON.stringify(daily) === JSON.stringify({ mode: 'times', times: ['08:00', '20:00'], days: [], tz: VN }), daily);
// 2026-12-18 10:00 in Vietnam = 03:00 UTC
const from = new Date('2026-12-18T03:00:00Z');
t('next: later today at 20:00', iso(nextRun(daily, from)) === '2026-12-18T13:00:00.000Z', iso(nextRun(daily, from)));
t('next: exactly at a time moves to the next one', iso(nextRun(daily, new Date('2026-12-18T13:00:00Z'))) === '2026-12-19T01:00:00.000Z');
t('next: after the last time, tomorrow morning', iso(nextRun(daily, new Date('2026-12-18T14:00:00Z'))) === '2026-12-19T01:00:00.000Z');
// Vietnam's day starts 7 h before UTC's: 2026-12-18 23:30 UTC is already the 19th at 06:30 there.
t('next: the day in the time zone, not UTC', iso(nextRun(daily, new Date('2026-12-18T23:30:00Z'))) === '2026-12-19T01:00:00.000Z');

const weekdays = cleanTiming({ mode: 'times', times: ['09:00'], days: [1, 2, 3, 4, 5], tz: VN }, 'UTC');
// 2026-12-18 is a Friday; after 09:00 there the next weekday is Monday the 21st.
t('weekdays: Friday afternoon → Monday', iso(nextRun(weekdays, new Date('2026-12-18T05:00:00Z'))) === '2026-12-21T02:00:00.000Z', iso(nextRun(weekdays, new Date('2026-12-18T05:00:00Z'))));
t('describe weekdays', describeTiming(weekdays) === 'Weekdays at 09:00');
const some = cleanTiming({ mode: 'times', times: ['07:30'], days: [6, 0], tz: VN }, 'UTC');
t('describe some days', describeTiming(some) === 'Every day at 07:30'.replace('Every day', 'Sun, Sat'), describeTiming(some));
t('all 7 days = every day', cleanTiming({ mode: 'times', times: ['07:30'], days: [0, 1, 2, 3, 4, 5, 6], tz: VN }, 'UTC').days?.length === 0);

const every = cleanTiming({ mode: 'every', everyHours: 6 }, VN);
t('every: falls back to the given zone', every.tz === VN && every.everyHours === 6);
t('every: 6 h after the last run', iso(nextRun(every, from, new Date('2026-12-18T01:00:00Z'))) === '2026-12-18T07:00:00.000Z');
t('every: never in the past', nextRun(every, from, new Date('2026-12-10T00:00:00Z')).getTime() > from.getTime());
t('describe every', describeTiming(every) === 'Every 6 hours' && describeTiming({ mode: 'every', everyHours: 1, tz: VN }) === 'Every hour');

t('bad time refused', throws(() => cleanTiming({ mode: 'times', times: ['25:00'] }, VN), /not a time/));
t('no time refused', throws(() => cleanTiming({ mode: 'times', times: [] }, VN), /at least one time/));
t('every 0 refused', throws(() => cleanTiming({ mode: 'every', everyHours: 0 }, VN), /1 to 24/));
t('unknown zone falls back', cleanTiming({ mode: 'every', everyHours: 2, tz: 'Mars/Base' }, VN).tz === VN);

// configs
const scan = cleanConfig('scan', { scope: 'competitor', platforms: ['tiktok', 'myspace'] });
t('scan: scope and known platforms', JSON.stringify(scan) === JSON.stringify({ scope: 'competitor', platforms: ['tiktok'], channelIds: [], terms: false, ready: 5 }), scan);
const TPL = '11111111-1111-4111-8111-111111111111';
t('batch: needs a template', throws(() => cleanConfig('batch', { products: [{ productName: 'A', link: 'https://x.com/a' }] }), /template/));
t('batch: needs a product', throws(() => cleanConfig('batch', { templateId: TPL, products: [] }), /at least one product/));
t('batch: a product needs its link', throws(() => cleanConfig('batch', { templateId: TPL, products: [{ productName: 'A', link: 'shop' }] }), /Product 1 \(A\)/));
const b = cleanConfig('batch', { templateId: TPL, products: [{ productName: 'A', link: 'https://x.com/a' }], perRun: '3' });
t('batch: per run kept', 'perRun' in b && b.perRun === 3);
t('batch: per run over 10 refused', throws(() => cleanConfig('batch', { templateId: TPL, products: [{ productName: 'A', link: 'https://x.com/a' }], perRun: 50 }), /1 to 10/));
const c = cleanConfig('clone_outliers', { products: [{ productName: 'A', link: 'https://x.com/a' }] });
t('clone: defaults ×3, 7 days, 1 a run, no scan first', 'minScore' in c && c.minScore === 3 && c.withinDays === 7 && c.perRun === 1 && c.scanFirst === false, c);
t('clone: ×1 refused', throws(() => cleanConfig('clone_outliers', { minScore: 1, products: [{ productName: 'A', link: 'https://x.com/a' }] }), /×1\.5/));

const P = ['A', 'B', 'C'].map((n) => ({ productName: n, link: `https://x.com/${n}` }));
const r1 = inTurn(P, 0, 2);
const r2 = inTurn(P, r1.next, 2);
t('in turn: A B, then C A', r1.picked.map((p) => p.productName).join('') === 'AB' && r2.picked.map((p) => p.productName).join('') === 'CA' && r2.next === 1);
t('in turn: a list that shrank wraps', inTurn(P, 7, 1).picked[0].productName === 'B');

// limits
const L = { maxPerDay: 4, maxPerWeek: 10, maxWaiting: 3 };
const u = (day: number, week: number, waiting: number, allDay = 0) => ({ day, week, waiting, allDay });
t('limits: room for all', JSON.stringify(allowance(2, L, u(0, 0, 0), null)) === JSON.stringify({ n: 2, why: null }));
t('limits: day cap trims', allowance(3, L, u(2, 2, 0), null).n === 2 && /4 videos a day/.test(allowance(3, L, u(2, 2, 0), null).why ?? ''));
t('limits: week cap stops', allowance(2, L, u(0, 10, 0), null).n === 0 && /7 days/.test(allowance(2, L, u(0, 10, 0), null).why ?? ''));
t('limits: waiting holds back', allowance(1, L, u(0, 0, 3), null).n === 0 && /3 of its videos still wait for/.test(allowance(1, L, u(0, 0, 3), null).why ?? ''));
t('limits: all schedules cap', allowance(3, L, u(0, 0, 0, 9), 10).n === 1 && /all schedules/.test(allowance(3, L, u(0, 0, 0, 9), 10).why ?? ''));
t('limits: none set', allowance(5, { maxPerDay: null, maxPerWeek: null, maxWaiting: null }, u(99, 999, 99, 999), null).n === 5);
const lc = cleanConfig('batch', { templateId: TPL, products: [{ productName: 'A', link: 'https://x.com/a' }] });
t('limits: new defaults hold back at 5, no caps', 'maxWaiting' in lc && lc.maxWaiting === 5 && lc.maxPerDay === null && lc.maxPerWeek === null, lc);
const lc2 = cleanConfig('batch', { templateId: TPL, products: [{ productName: 'A', link: 'https://x.com/a' }], maxPerDay: '3', maxWaiting: null });
t('limits: typed caps kept, empty = none', 'maxPerDay' in lc2 && lc2.maxPerDay === 3 && lc2.maxWaiting === null, lc2);
t('limits: 0.5 refused', throws(() => cleanConfig('batch', { templateId: TPL, products: [{ productName: 'A', link: 'https://x.com/a' }], maxPerDay: 0.5 }), /whole number/));
const cp = cleanConfig('clone_outliers', { products: [{ productName: 'A', link: 'https://x.com/a' }] });
t('clone: asks to pick unless told', 'pick' in cp && cp.pick === true && cleanConfig('clone_outliers', { pick: false, products: [{ productName: 'A', link: 'https://x.com/a' }] }).hasOwnProperty('pick'));
t('start of day in Vietnam', iso(startOfDay(new Date('2026-12-18T03:00:00Z'), VN)) === '2026-12-17T17:00:00.000Z');

// pause until a day
const now0 = new Date('2026-12-18T03:00:00Z'); // 10:00 in Vietnam
const pu = cleanPause('2026-12-25', VN, now0)!;
t('pause: a day is its midnight there', iso(pu) === '2026-12-24T17:00:00.000Z', iso(pu));
t('pause: none', cleanPause(null, VN, now0) === null && cleanPause('', VN, now0) === null);
t('pause: today or before refused', throws(() => cleanPause('2026-12-18', VN, now0), /after today/));
t('pause: over a year refused', throws(() => cleanPause('2028-01-01', VN, now0), /a year/));
t('pause: nonsense refused', throws(() => cleanPause('soon', VN, now0), /pick a day/));
t('pause: set times start at the first time that day', iso(firstRun(daily, now0, pu)) === '2026-12-25T01:00:00.000Z', iso(firstRun(daily, now0, pu)));
const midnight = cleanTiming({ mode: 'times', times: ['00:00'], tz: VN }, 'UTC');
t('pause: a 00:00 time runs the day it comes back', iso(firstRun(midnight, now0, pu)) === iso(pu));
const every6 = cleanTiming({ mode: 'every', everyHours: 6, tz: VN }, 'UTC');
t('pause: every 6 hours starts as it comes back', iso(firstRun(every6, now0, pu)) === '2026-12-24T17:01:00.000Z');
t('pause: a pause over runs as usual', iso(firstRun(daily, now0, new Date('2026-12-01T00:00:00Z'))) === iso(nextRun(daily, now0)));

// tags: which product a competitor's video is cloned for
t('tags: case and accents ignored', tagHits('POV: the DIA DE LOS MUERTOS jersey', ['Día de los Muertos']).length === 1);
t('tags: whole words only', tagHits('dodgersfan haul', ['Dodgers']).length === 0 && tagHits('#dodgers haul', ['Dodgers']).length === 1);
t('tags: đ folds to d', tagHits('áo đội tuyển', ['doi tuyen']).length === 1);
t('tags: regex characters are plain', tagHits('49ers (gold) drop', ['(gold)']).length === 1 && tagHits('anything', ['.*']).length === 0);
const lib = [
  { productName: 'Dodgers home', tags: ['Dodgers'] },
  { productName: 'Dodgers Día', tags: ['Dodgers', 'Día de los Muertos'] },
  { productName: 'Lakers', tags: ['Lakers'] },
  { productName: 'Plain', tags: [] },
];
t('tags: most tags found wins', matchProduct('Dodgers Dia de los Muertos drop', lib, 0).index === 1);
t('tags: a tie goes to the one next in turn', matchProduct('Dodgers night', lib, 1).index === 1 && matchProduct('Dodgers night', lib, 2).index === 0);
t('tags: none found = in turn', JSON.stringify(matchProduct('cute cat', lib, 3)) === JSON.stringify({ index: 3, tags: [] }));
const as = assignProducts(['Lakers win', 'cat video', 'dog video'], lib, 0, true);
t('tags: several — a match keeps the turn, others take it', as.picks.map((x) => x.index).join() === '2,0,1' && as.next === 2, as);
const at = assignProducts(['Lakers win', 'cat video'], lib, 0, false);
t('tags: off = in turn only', at.picks.map((x) => x.index).join() === '0,1' && at.next === 2, at);
t('tags: cleaned, split by commas, no repeats', cleanTags(' Dodgers , dodgers,Día de los  Muertos,, ').join('|') === 'Dodgers|Día de los Muertos');
t('tags: at most 20', throws(() => cleanTags(Array.from({ length: 21 }, (_, i) => 't' + i)), /20 tags/));
const cm = cleanConfig('clone_outliers', { products: [{ productId: '11111111-1111-4111-8111-111111111111', productName: 'A', link: 'https://x.com/a' }, { productId: 'nope', productName: 'B', link: 'https://x.com/b' }] });
t('clone: matches by tags unless told; a library product keeps its id', 'match' in cm && cm.match === 'tags' && cm.products[0].productId === '11111111-1111-4111-8111-111111111111' && !('productId' in cm.products[1]), cm);

// Trends keywords
const KP = [{ productName: 'A', link: 'https://x.com/a' }];
const old = cleanConfig('clone_outliers', { products: KP });
t('clone: saved before keywords = competitors only', 'fromChannels' in old && old.fromChannels === true && old.fromTerms === false && old.termIds.length === 0, old);
const kw = cleanConfig('clone_outliers', { products: KP, fromChannels: false, fromTerms: true, termIds: ['11111111-1111-4111-8111-111111111111', 'bad'] });
t('clone: keywords only, bad ids dropped', 'fromTerms' in kw && kw.fromTerms && !kw.fromChannels && kw.termIds.length === 1, kw);
t('clone: neither source refused', throws(() => cleanConfig('clone_outliers', { products: KP, fromChannels: false }), /competitors, from keywords/));
const sk = cleanConfig('scan', { terms: true });
t('scan: keywords only when ticked', 'terms' in sk && sk.terms === true && (cleanConfig('scan', {}) as { terms: boolean }).terms === false);
const rd = (ready: unknown) => (cleanConfig('scan', { terms: true, ready }) as { ready: number }).ready;
t('scan: videos kept ready, 0 = off, 5 when not said', rd(0) === 0 && rd('8') === 8 && rd(undefined) === 5 && throws(() => rd(13), /0 to 12/));
t('ready: the most of those that search keywords, else the default', mostReady([]) === 5 && mostReady([{ terms: false, ready: 0 }]) === 5 && mostReady([{ terms: true, ready: 0 }]) === 0 && mostReady([{ terms: true, ready: 0 }, { terms: true, ready: 3 }]) === 3 && mostReady([{ terms: true }]) === 5);

console.log(`\n${ok} ok, ${bad} failed`);
process.exit(bad ? 1 : 0);
