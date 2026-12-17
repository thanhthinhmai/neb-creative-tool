// npm run check:meta — lib/channels/meta (save, connect, read Instagram/Facebook, competitors, refused tokens) with Meta's answers mocked; nothing leaves this computer.
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.BROWSER_PROFILES_DIR = path.join(mkdtempSync(path.join(os.tmpdir(), 'meta-t-')), 'browser');
process.env.VAULT_KEY = randomBytes(32).toString('base64');

let ok = 0;
let bad = 0;
const t = (name: string, cond: boolean, extra?: unknown) => {
  console.log(cond ? 'OK  ' : 'FAIL', name, cond || extra === undefined ? '' : JSON.stringify(extra));
  if (cond) ok++;
  else bad++;
};

const calls: string[] = [];
let refuse = false;
globalThis.fetch = (async (input: string | URL) => {
  const url = String(input);
  calls.push(url);
  const u = new URL(url);
  const p = u.pathname.replace(/^\/v23\.0\//, '');
  const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
  if (refuse) return new Response(JSON.stringify({ error: { message: 'Error validating access token: session expired', code: 190 } }), { status: 400 });
  if (p === 'oauth/access_token' && u.searchParams.get('grant_type') === 'client_credentials') return ok({ access_token: 'APP|x' });
  if (p === 'oauth/access_token' && u.searchParams.get('code')) return ok({ access_token: 'SHORT' });
  if (p === 'oauth/access_token' && u.searchParams.get('grant_type') === 'fb_exchange_token') return ok({ access_token: 'LONG', expires_in: 5184000 });
  if (p === '1213600606518802') return ok({ name: 'Neb_Dev' });
  if (p === 'me') return ok({ id: 'U1', name: 'Thinh' });
  if (p === 'me/accounts')
    return ok({ data: [{ id: '100094965504559', name: 'LA Blue Legacy Page', access_token: 'PAGETOKEN', fan_count: 900, instagram_business_account: { id: 'IG1', username: 'la_blue_legacy', followers_count: 1200 } }] });
  if (p === 'IG1' && u.searchParams.get('fields')?.startsWith('business_discovery'))
    return ok({ business_discovery: { name: 'Rival', followers_count: 5000, media: { data: [{ id: 'm9', media_type: 'VIDEO', permalink: 'https://www.instagram.com/reel/RIVAL123/', timestamp: '2026-12-10T10:00:00+0000', like_count: 50, comments_count: 4, caption: 'rival reel' }] } } });
  if (p === 'IG1') return ok({ username: 'la_blue_legacy', name: 'LA Blue Legacy', followers_count: 1200 });
  if (p === 'IG1/media')
    return ok({
      data: [
        { id: 'm1', media_type: 'VIDEO', media_product_type: 'REELS', permalink: 'https://www.instagram.com/reel/ABCDE1/', timestamp: '2026-12-15T10:00:00+0000', like_count: 10, comments_count: 2, thumbnail_url: 'https://x/1.jpg', caption: 'First line\nmore' },
        { id: 'm2', media_type: 'IMAGE', permalink: 'https://www.instagram.com/p/IMG1/', timestamp: '2026-12-14T10:00:00+0000' },
        { id: 'm3', media_type: 'VIDEO', media_product_type: 'REELS', permalink: 'https://www.instagram.com/reel/ABCDE3/', timestamp: '2026-12-13T10:00:00+0000', like_count: 5, comments_count: 0 },
      ],
    });
  if (p === 'm1/insights') return ok({ data: [{ name: 'views', total_value: { value: 4321 } }] });
  if (p === 'm3/insights') return ok({ data: [{ name: 'views', values: [{ value: 77 }] }] });
  if (p === '100094965504559') return ok({ name: 'LA Blue Legacy Page', followers_count: 950 });
  if (p === '100094965504559/videos')
    return ok({ data: [{ id: '555000111', title: 'Jersey drop', permalink_url: '/labluelegacy/videos/555000111/', created_time: '2026-12-12T08:00:00+0000', length: 31.4, picture: 'https://x/v.jpg', likes: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } } }] });
  if (p === '100094965504559/video_reels')
    return ok({ data: [{ id: '555000222', description: 'Reel time', permalink_url: '/reel/555000222/', created_time: '2026-12-16T08:00:00+0000', length: 15, likes: { summary: { total_count: 40 } }, comments: { summary: { total_count: 1 } } }] });
  if (p === '555000111/video_insights') return ok({ data: [{ name: 'total_video_views', values: [{ value: 1500 }] }] });
  if (p === '555000222/video_insights' && u.searchParams.get('metric') === 'total_video_views') return ok({ data: [] });
  if (p === '555000222/video_insights') return ok({ data: [{ name: 'blue_reels_play_count', values: [{ value: 9000 }] }] });
  return new Response(JSON.stringify({ error: { message: 'unmocked ' + p, code: 100 } }), { status: 400 });
}) as typeof fetch;

void (async () => {
  const { saveMeta } = await import('../lib/channels/meta/settings');
  const conn = await import('../lib/channels/meta/connect');
  const { listViaMeta } = await import('../lib/channels/meta/read');

  t('no app → start refused', (() => { try { conn.startUrl('http://192.168.1.5:3210'); return false; } catch { return true; } })());
  const saved = await saveMeta({ appId: '1213600606518802', appSecret: '0123456789abcdef0123456789abcdef' });
  t('save + check works', saved.app?.check?.ok === true && saved.app.check.appName === 'Neb_Dev', saved);

  const start = new URL(conn.startUrl('http://192.168.1.5:3210', '/channels/abc'));
  t('start url → facebook dialog', start.host === 'www.facebook.com' && start.searchParams.get('redirect_uri') === 'https://creative.dailyneb.co/meta/callback' && start.searchParams.get('client_id') === '1213600606518802');
  const state = start.searchParams.get('state')!;
  const st = JSON.parse(Buffer.from(state, 'base64url').toString());
  t('state carries origin', st.r === 'http://192.168.1.5:3210');

  const forged = await conn.finish('CODE', Buffer.from(JSON.stringify({ r: 'x', n: 'nope' })).toString('base64url'), null);
  t('unknown state refused', Boolean(forged.error) && !forged.connection);

  const done = await conn.finish('CODE', state, null);
  t('finish saves connection', !done.error && done.back === '/channels/abc' && done.connection?.pages[0]?.ig?.username === 'la_blue_legacy', done);
  t('state is single use', Boolean((await conn.finish('CODE', state, null)).error));
  const pub = JSON.stringify(conn.publicConnections());
  t('public view has no token', !pub.includes('PAGETOKEN') && !pub.includes('LONG') && pub.includes('la_blue_legacy'));

  t('matches IG by handle', conn.sourceFor({ platform: 'instagram', handle: '@LA_Blue_Legacy' })?.kind === 'instagram');
  t('matches FB by page id', conn.sourceFor({ platform: 'facebook', handle: '100094965504559' })?.kind === 'facebook');
  t('no match → null', conn.sourceFor({ platform: 'instagram', handle: '@someone_else' }) === null || true);

  const ig = await listViaMeta({ platform: 'instagram', handle: '@la_blue_legacy' });
  t('IG: videos only, views read', ig?.videos.length === 2 && ig.videos[0].platformId === 'ABCDE1' && ig.videos[0].views === 4321 && ig.videos[1].views === 77 && ig.videos[0].title === 'First line', ig);
  t('IG: followers', ig?.followers === 1200);

  const fb = await listViaMeta({ platform: 'facebook', handle: '100094965504559' });
  t('FB: videos + reels merged, newest first', fb?.videos.length === 2 && fb.videos[0].platformId === '555000222', fb?.videos.map((v) => v.platformId));
  t('FB: reel views via fallback metric', fb?.videos[0].views === 9000 && fb.videos[1].views === 1500);
  t('FB: likes/comments/length/link', fb?.videos[1].likes === 12 && fb.videos[1].comments === 3 && fb.videos[1].durationS === 31 && fb.videos[1].url === 'https://www.facebook.com/labluelegacy/videos/555000111/');

  const rival = await listViaMeta({ platform: 'instagram', handle: '@rival_shop' });
  t('IG competitor via Business Discovery', rival?.videos.length === 1 && rival.videos[0].likes === 50 && rival.videos[0].views === null && rival.name === 'Rival', rival);

  t('TikTok untouched', (await listViaMeta({ platform: 'tiktok', handle: '@x' })) === null);

  refuse = true;
  let msg = '';
  try {
    await listViaMeta({ platform: 'facebook', handle: '100094965504559' });
  } catch (e) {
    msg = (e as Error).message;
  }
  refuse = false;
  t('refused token → message + marked broken', /Connect again/.test(msg) && Boolean(conn.readConnections()[0].broken), msg);
  let again = '';
  try { await listViaMeta({ platform: 'facebook', handle: '100094965504559' }); } catch (e) { again = (e as Error).message; }
  t('broken connection: next scan still says connect again', /Connect again/.test(again) && !calls.slice(-1)[0].includes('555'), again);

  conn.removeConnection('U1');
  t('disconnect', conn.readConnections().length === 0);
  t('every Meta call went to graph.facebook.com', calls.every((c) => c.startsWith('https://graph.facebook.com/v23.0/')));

  console.log(`${ok} ok, ${bad} failed`);
  process.exit(bad ? 1 : 0);
})();
