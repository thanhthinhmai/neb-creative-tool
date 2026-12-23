// npm run check:trends — lib/trends (pure parts, and the search readers with ScrapeCreators' answers mocked from its docs' examples); nothing leaves this computer.
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.BROWSER_PROFILES_DIR = path.join(mkdtempSync(path.join(os.tmpdir(), 'trends-t-')), 'browser');
process.env.VAULT_KEY = randomBytes(32).toString('base64');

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
const fixture = (name: string) => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'trends', `${name}.json`), 'utf8'));

// ScrapeCreators mocked: the route asked → the docs' example answer for it.
const calls: { route: string; params: Record<string, string> }[] = [];
const ANSWERS: Record<string, string> = {
  '/v1/tiktok/search/keyword': 'tiktok-keyword',
  '/v1/tiktok/search/hashtag': 'tiktok-hashtag',
  '/v2/instagram/reels/search': 'instagram-reels',
  '/v1/youtube/search': 'youtube-search',
  '/v1/youtube/search/hashtag': 'youtube-hashtag',
};
globalThis.fetch = (async (input: string | URL) => {
  const u = new URL(String(input));
  calls.push({ route: u.pathname, params: Object.fromEntries(u.searchParams) });
  // A real keyword answer (2026-12-18): videos bare, not wrapped in aweme_info.
  const name = u.pathname === '/v1/tiktok/search/keyword' && u.searchParams.get('query') === 'flat' ? 'tiktok-keyword-flat' : ANSWERS[u.pathname];
  return new Response(JSON.stringify(name ? fixture(name) : { message: 'no such route' }), { status: name ? 200 : 404 });
}) as typeof fetch;

async function main() {
  const { cleanTerm, cleanPlatforms, platformsOf, scoreTerm, dueTerms, measureOf } = await import('../lib/trends/terms');
  const { searchOn, ttItem, igReel, ytItem, fillYt } = await import('../lib/trends/sources');
  // A key saved (its free check answers 404 here: saved all the same).
  await (await import('../lib/channels/scrapecreators')).saveSc({ apiKey: 'sc_live_TESTKEY_1234567890' });

  // ---- YouTube left alone once it refuses us ----
  const yr = await import('../lib/social/youTubeRest');
  t('youtube links', yr.isYouTube('https://www.youtube.com/shorts/a') && yr.isYouTube('https://youtu.be/a') && !yr.isYouTube('youtubetab:approximate_date') && !yr.isYouTube('https://notyoutube.com/a'));
  t('refusals told from closed videos', yr.refusesUs("Sign in to confirm you're not a bot. Use --cookies") && yr.refusesUs('HTTP Error 429: Too Many Requests') && !yr.refusesUs('rate-limit reached or login required') && !yr.refusesUs('Private video. Sign in'));
  let at = 0;
  let most = 0;
  const read = () => yr.youTubeTurn(async () => { most = Math.max(most, ++at); await new Promise((r) => setTimeout(r, 20)); at--; });
  await Promise.all([read(), read()]);
  t('read one at a time', most === 1, most);
  yr.restYouTube();
  let asked = false;
  const said = await yr.youTubeTurn(async () => { asked = true; }).catch((e: Error) => e.message);
  t('not asked while resting', !asked && /asks it again after/.test(String(said)), said);
  const before = calls.length;
  await searchOn('youtube', 'run').catch(() => null);
  t('no credit spent while resting', calls.length === before);
  yr.youTubeAnswered();
  t('an answer ends the rest', yr.youTubeRest() === null);

  // ---- terms ----
  t('term: lower case, single spaces', cleanTerm('  Serum   Review ') === 'serum review');
  t('term: a hashtag loses its spaces', cleanTerm('#Skin Care') === '#skincare');
  t('term: empty refused', throws(() => cleanTerm('  '), /Type a word/) && throws(() => cleanTerm('#'), /Type a word/));
  t('term: over 80 characters refused', throws(() => cleanTerm('a'.repeat(81)), /80/));
  t('platforms: all three = none stored', cleanPlatforms(['tiktok', 'youtube', 'instagram', 'tiktok']).length === 0);
  t('platforms: unknown dropped', cleanPlatforms(['tiktok', 'facebook']).join() === 'tiktok');
  t('platforms: none stored = all three, in order', platformsOf([]).join() === 'tiktok,instagram,youtube' && platformsOf(['youtube', 'tiktok']).join() === 'tiktok,youtube');

  // ---- scores ----
  const d = (days: number) => new Date(Date.UTC(2026, 11, 17) - days * 86_400_000);
  const rows = [
    { id: 'a', platform: 'tiktok', views: 1000, likes: 1, at: d(1) },
    { id: 'b', platform: 'tiktok', views: 2000, likes: 1, at: d(2) },
    { id: 'c', platform: 'tiktok', views: 9000, likes: 1, at: d(3) },
    { id: 'i1', platform: 'instagram', views: null, likes: 100, at: d(1) },
    { id: 'i2', platform: 'instagram', views: null, likes: 500, at: d(2) },
    { id: 'i3', platform: 'instagram', views: null, likes: 100, at: d(3) },
  ];
  const sc = scoreTerm(rows);
  t('score: against the median of the same platform', sc.medians.tiktok === 2000 && sc.scores.get('c') === 4.5, sc);
  t('score: Instagram by likes', sc.medians.instagram === 100 && sc.scores.get('i2') === 5, sc);
  t('measure: views, likes on Instagram', measureOf({ platform: 'tiktok', views: 5, likes: 9 }) === 5 && measureOf({ platform: 'instagram', views: null, likes: 9 }) === 9);
  const due = dueTerms([{ id: 'x', lastScanAt: d(0) }, { id: 'y', lastScanAt: null }, { id: 'z', lastScanAt: d(3) }], d(0), 86_400_000, 5);
  t('due: never searched first, then the oldest; today’s left', due.map((x) => x.id).join() === 'y,z', due);

  // ---- readers ----
  t('tiktok: no id or author → nothing', ttItem({ aweme_id: '', author: { unique_id: 'a' } }) === null && ttItem({ aweme_id: '7334621391758642478' }) === null);
  const tk = await searchOn('tiktok', 'super bowl');
  const call1 = calls.at(-1)!;
  t('tiktok keyword: route, this month, relevance, untrimmed (the trimmed answer has no sound)', call1.route === '/v1/tiktok/search/keyword' && call1.params.query === 'super bowl' && call1.params.date_posted === 'this-month' && call1.params.sort_by === 'relevance' && !('trim' in call1.params), call1);
  const flat = await searchOn('tiktok', 'flat');
  t('tiktok keyword: bare videos read too (real answer)', flat.length === 2 && flat[0].url === 'https://www.tiktok.com/@theebonita/video/7714815635913542942' && flat[0].views === 16294 && flat[0].authorFollowers === 1051, flat[0]);
  const v = tk[0];
  t('tiktok keyword: link built from author and id', Boolean(v) && v.url === `https://www.tiktok.com/@${v.handle.slice(1)}/video/${v.platformId}` && v.authorUrl === `https://www.tiktok.com/${v.handle}`, v);
  t('tiktok keyword: views, likes, ms → s, date, sound', v.views === 31677 && v.likes === 355 && v.durationS === 83.9 && v.publishedAt?.getTime() === 1707724682000 && Boolean(v.soundId?.startsWith('tiktok:')), v);
  const th = await searchOn('tiktok', '#superbowl');
  const call2 = calls.at(-1)!;
  t('tiktok hashtag: route, no #', call2.route === '/v1/tiktok/search/hashtag' && call2.params.hashtag === 'superbowl', call2);
  t('tiktok hashtag: read, follower count 0 = unknown', th.length > 0 && th.every((x) => x.platform === 'tiktok' && x.authorFollowers !== 0), th[0]);
  const ig = await searchOn('instagram', 'dogs');
  const call3 = calls.at(-1)!;
  t('instagram: route, last month', call3.route === '/v2/instagram/reels/search' && call3.params.date_posted === 'last-month', call3);
  t('instagram: reels read, no views, likes kept', ig.length > 0 && ig.every((x) => x.views === null && x.url.startsWith('https://www.instagram.com/reel/')) && ig.some((x) => x.likes != null), ig[0]);
  t('instagram: original audio is no sound', igReel({ shortcode: 'ABCDEFG', clips_music_attribution_info: { audio_id: '1', uses_original_audio: true } })?.soundId === null);
  const yt = await searchOn('youtube', 'run');
  const call4 = calls.at(-1)!;
  t('youtube: route, Shorts this month', call4.route === '/v1/youtube/search' && call4.params.type === 'shorts' && call4.params.uploadDate === 'this_month', call4);
  t('youtube: a Short gets a /shorts link, views read', yt.some((x) => x.url.startsWith('https://www.youtube.com/shorts/') && x.views != null), yt.slice(0, 2));
  t('youtube: handle → channel link', ytItem({ id: 'uMNvF-lSCHg', channel: { handle: 'abbyandryan' } })?.authorUrl === 'https://www.youtube.com/@abbyandryan');
  const bare = ytItem({ type: 'short', id: '4W3K490Uzjg', url: 'https://www.youtube.com/watch?v=4W3K490Uzjg', title: 'What jersey' })!;
  const filled = fillYt(bare, { view_count: 1234, upload_date: '20261210', duration: 21, thumbnail: 'https://i.ytimg.com/x.jpg', channel: 'Jersey Club', uploader_id: '@jerseyclub', channel_url: 'https://www.youtube.com/channel/UC1' });
  t('youtube: a bare Short filled from yt-dlp', filled.views === 1234 && Boolean(filled.publishedAt?.toISOString().startsWith('2026-12-10')) && filled.handle === '@jerseyclub' && filled.authorUrl === 'https://www.youtube.com/@jerseyclub' && filled.durationS === 21 && filled.url === 'https://www.youtube.com/shorts/4W3K490Uzjg', filled);
  t('youtube: the search’s own values kept', fillYt({ ...bare, views: 9 }, { view_count: 1 }).views === 9);
  const yh = await searchOn('youtube', '#run');
  t('youtube hashtag: route', calls.at(-1)!.route === '/v1/youtube/search/hashtag' && calls.at(-1)!.params.hashtag === 'run' && yh.every((x) => x.platform === 'youtube'), calls.at(-1));

  console.log(`\n${ok} ok, ${bad} failed`);
  process.exit(bad ? 1 : 0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
