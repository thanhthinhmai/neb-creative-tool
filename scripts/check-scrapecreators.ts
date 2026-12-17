// npm run check:scrapecreators — lib/channels/scrapecreators (key, Instagram and Facebook lists, one video, refusals) with ScrapeCreators' answers mocked; nothing leaves this computer.
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.BROWSER_PROFILES_DIR = path.join(mkdtempSync(path.join(os.tmpdir(), 'sc-t-')), 'browser');
process.env.VAULT_KEY = randomBytes(32).toString('base64');

let ok = 0;
let bad = 0;
const t = (name: string, cond: boolean, extra?: unknown) => {
  console.log(cond ? 'OK  ' : 'FAIL', name, cond || extra === undefined ? '' : JSON.stringify(extra));
  if (cond) ok++;
  else bad++;
};

const KEY = 'sc_live_TESTKEY_1234567890';
const calls: string[] = [];
let status = 0;
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const u = new URL(String(input));
  calls.push(u.pathname + u.search);
  const res = (j: unknown, s = 200) => new Response(JSON.stringify(j), { status: s, headers: { 'content-type': 'application/json' } });
  const key = new Headers(init?.headers).get('x-api-key');
  if (key !== KEY) return res({ success: false, message: 'Invalid API key' }, 401);
  if (status) return res({ success: false, message: 'no credits' }, status);
  const q = u.searchParams;
  switch (u.pathname) {
    case '/v1/account/credit-balance':
      return res({ success: true, creditCount: 1300, message: 'You have 1300 credits remaining.' });
    case '/v1/instagram/profile':
      return res({ success: true, credits_remaining: 1299, data: { user: { full_name: 'Houston Diamond', username: 'houston_diamond_threads', edge_followed_by: { count: 4321 } } } });
    case '/v2/instagram/user/posts':
      if (!q.get('next_max_id'))
        return res({
          success: true,
          credits_remaining: 1298,
          more_available: true,
          next_max_id: 'P2',
          items: [
            { code: 'REEL1', media_type: 2, product_type: 'clips', play_count: 5000, like_count: 300, comment_count: 12, taken_at: 1765900000, caption: { text: 'Game day fit\nmore' }, video_duration: 14.2, image_versions2: { candidates: [{ url: 'https://cdn/1.jpg' }] } },
            { code: 'PHOTO1', media_type: 1, product_type: 'feed', like_count: 80, taken_at: 1765800000 },
          ],
        });
      return res({ success: true, credits_remaining: 1297, more_available: false, items: [{ code: 'REEL2', media_type: 2, product_type: 'clips', ig_play_count: 77, like_count: 5, comment_count: 0, taken_at: 1765700000 }] });
    case '/v1/facebook/profile/reels':
      return res({
        success: true,
        credits_remaining: 1296,
        reels: [
          { id: 'x', video_id: '1114235920664408', url: 'https://www.facebook.com/reel/1114235920664408', view_count: 900, creation_time: '2026-12-13T20:51:28.000Z', thumbnail: 'https://cdn/r.jpg', play_time_in_ms: 22035, author: { name: 'LA Blue Legacy' } },
          { id: 'y', video_id: '2224235920664409', url: 'https://www.facebook.com/reel/2224235920664409', view_count: 1200, creation_time: '2026-12-12T20:51:28.000Z', description: 'Second reel' },
        ],
      });
    case '/v1/facebook/profile/posts':
      return res({
        success: true,
        credits_remaining: 1295,
        posts: [
          { id: 'p1', url: 'https://www.facebook.com/reel/1114235920664408', text: 'Reel post', videoViewCount: 931, reactionCount: 40, commentCount: 3, publishTime: 1765659088, videoDetails: { thumbnailUrl: 'https://cdn/t.jpg' } },
          { id: 'p2', url: 'https://www.facebook.com/labluelegacy/posts/pfbid0abc', text: 'A photo post', reactionCount: 9, commentCount: 1, publishTime: 1765559088 },
        ],
      });
    case '/v1/instagram/post':
      return res({ success: true, credits_remaining: 1294, data: { xdt_shortcode_media: { shortcode: 'REEL9', is_video: true, product_type: 'clips', video_play_count: 4651, video_view_count: 1639, edge_media_preview_like: { count: 153 }, edge_media_to_parent_comment: { count: 17 }, edge_media_to_caption: { edges: [{ node: { text: 'One reel' } }] }, taken_at_timestamp: 1765000000, owner: { username: 'rival', full_name: 'Rival' } } } });
    case '/v1/facebook/post':
      return res({ success: true, credits_remaining: 1293, post_id: '3334235920664400', url: 'https://www.facebook.com/reel/3334235920664400', description: 'FB one', creation_time: '2025-09-18T06:30:18.000Z', view_count: 133000, like_count: 2095, comment_count: 48, author: { name: 'Rival Page' } });
  }
  return res({ success: false, message: 'unmocked ' + u.pathname }, 404);
}) as typeof fetch;

void (async () => {
  const sc = await import('../lib/channels/scrapecreators');
  const { readMode } = await import('../lib/channels/meta/connect');
  const { listChannel } = await import('../lib/channels/scan');

  t('no key: not configured', !sc.scConfigured() && sc.publicSc().key === null);
  t('no key: Instagram read by hand', readMode({ platform: 'instagram', handle: '@houston_diamond_threads' }) === 'hand');

  let err = '';
  await sc.saveSc({ apiKey: 'has spaces in it' }).catch((e: Error) => (err = e.message));
  t('a malformed key is refused before asking', /Paste the API key/.test(err) && calls.length === 0);

  let v = await sc.saveSc({ apiKey: 'sc_live_WRONG_000000000' });
  t('a wrong key is saved with the reason', v.key?.check?.ok === false && /refused the API key/.test(v.key.check.error ?? ''), v);

  v = await sc.saveSc({ apiKey: KEY });
  t('a good key: works, credits from the free balance call', v.key?.check?.ok === true && v.key.credits === 1300 && calls.at(-1) === '/v1/account/credit-balance', v);
  t('the key never comes back whole', v.key?.key === '•••7890' && !JSON.stringify(v).includes(KEY));
  const raw = readFileSync(path.join(process.env.BROWSER_PROFILES_DIR!, 'scrapecreators-settings.json'), 'utf8');
  t('the key is sealed on disk', !raw.includes(KEY));

  t('with a key: Instagram and Facebook read through ScrapeCreators', readMode({ platform: 'instagram', handle: '@x' }) === 'scrapecreators' && readMode({ platform: 'facebook', handle: 'x' }) === 'scrapecreators');
  t('TikTok still scans by itself', readMode({ platform: 'tiktok', handle: '@x' }) === 'scan');

  calls.length = 0;
  const ig = await listChannel({ platform: 'instagram', url: 'https://www.instagram.com/houston_diamond_threads/', handle: '@houston_diamond_threads' });
  t('Instagram: name and followers from the profile', ig.name === 'Houston Diamond' && ig.followers === 4321, ig);
  t('Instagram: videos only, both pages', ig.videos.map((x) => x.platformId).join() === 'REEL1,REEL2', ig.videos);
  const r1 = ig.videos[0];
  t('Instagram: views, likes, comments, date, first caption line, cover, length', r1.views === 5000 && r1.likes === 300 && r1.comments === 12 && r1.publishedAt?.getTime() === 1765900000000 && r1.title === 'Game day fit' && r1.thumbnailUrl === 'https://cdn/1.jpg' && r1.durationS === 14.2, r1);
  t('Instagram: reel link', r1.url === 'https://www.instagram.com/reel/REEL1/');
  t('Instagram: ig_play_count when play_count is missing', ig.videos[1].views === 77);
  t('Instagram: 3 requests (profile + 2 pages), handle without @', calls.length === 3 && calls.every((c) => !c.includes('%40')), calls);
  t('credits left noted from the answers', sc.publicSc().key?.credits === 1297);

  calls.length = 0;
  const fb = await listChannel({ platform: 'facebook', url: 'https://www.facebook.com/labluelegacy', handle: 'labluelegacy' });
  t('Facebook: reels listed, photo post skipped', fb.videos.map((x) => x.platformId).join() === '1114235920664408,2224235920664409', fb.videos);
  const f1 = fb.videos.find((x) => x.platformId === '1114235920664408')!;
  t('Facebook: exact views, likes and comments from the post', f1.views === 931 && f1.likes === 40 && f1.comments === 3, f1);
  t('Facebook: badge views when no post', fb.videos[1].views === 1200 && fb.videos[1].title === 'Second reel');
  t('Facebook: page name from the author, length from ms', fb.name === 'LA Blue Legacy' && f1.durationS === 22, fb);
  t('Facebook: 2 requests (reels without more pages + posts)', calls.length === 2, calls);

  const one = await sc.readVideoSc('https://www.instagram.com/reel/REEL9/?igsh=abc');
  t('one Instagram video: play count (not view count), likes, comments', one.video.platformId === 'REEL9' && one.video.views === 4651 && one.video.likes === 153 && one.video.comments === 17 && one.channelName === 'Rival', one);
  const two = await sc.readVideoSc('https://www.facebook.com/reel/3334235920664400');
  t('one Facebook video', two.video.platformId === '3334235920664400' && two.video.views === 133000 && two.video.likes === 2095 && two.video.publishedAt?.toISOString() === '2025-09-18T06:30:18.000Z', two);

  status = 402;
  err = '';
  await listChannel({ platform: 'instagram', url: 'https://www.instagram.com/x/', handle: '@x' }).catch((e: Error) => (err = e.message));
  t('out of credits: said so', /out of credits/.test(err), err);
  status = 404;
  err = '';
  await listChannel({ platform: 'instagram', url: 'https://www.instagram.com/x/', handle: '@x' }).catch((e: Error) => (err = e.message));
  t('a private or missing profile: said so', /ScrapeCreators/.test(err), err);
  status = 0;

  sc.clearSc();
  t('cleared: read by hand again', !sc.scConfigured() && readMode({ platform: 'instagram', handle: '@x' }) === 'hand');

  console.log(`\n${ok} ok, ${bad} failed`);
  process.exit(bad ? 1 : 0);
})();
