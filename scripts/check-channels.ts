/**
 * Checks the pure parts of /channels (lib/channels): which platform a link is
 * on and how it is written, video ids from links, scores against the median,
 * one stats row per video per day, merging and ordering what a scan reads;
 * videos tagged to our channels (lib/channels/rules.ts): the import's channel
 * column, who sees what, a tag's status changes, hashtags and planned times.
 *   npx tsx scripts/check-channels.ts      (npm run check:channels)
 */
import { ChannelLinkError, cleanVideoUrl, detectChannel, listingUrls, videoIdFromUrl } from '../lib/channels/platform';
import { dueForScan, mergeById, newestFirst, planStat, rescore, sameDay } from '../lib/channels/score';
import { fromRaw } from '../lib/channels/scan';
import {
  chipText,
  channelVisible,
  cleanCaption,
  cleanHashtags,
  dayRange,
  managedFirst,
  matchChannelCell,
  nextStatus,
  readDay,
  readPlannedAt,
  sortChips,
  videoVisible,
  type ChannelRef,
  type TargetChip,
} from '../lib/channels/rules';
import { readImport, SAMPLE_CSV } from '../lib/social/importFile';

let failed = 0;
let passed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) passed++;
  else {
    failed++;
    console.log(`✗ ${name}\n    got  ${g}\n    want ${w}`);
  }
}
function throws(name: string, fn: () => unknown, match?: RegExp) {
  try {
    fn();
    failed++;
    console.log(`✗ ${name}: did not throw`);
  } catch (e) {
    if (!(e instanceof ChannelLinkError) || (match && !match.test(e.message))) {
      failed++;
      console.log(`✗ ${name}: threw ${(e as Error).message}`);
    } else passed++;
  }
}

// ── Detection and normalization ──
const d = (s: string) => {
  const c = detectChannel(s);
  return [c.platform, c.url, c.handle];
};
eq('tiktok profile', d('https://www.tiktok.com/@Khaby.Lame?lang=en'), ['tiktok', 'https://www.tiktok.com/@khaby.lame', '@khaby.lame']);
eq('tiktok without scheme', d('tiktok.com/@brand_x'), ['tiktok', 'https://www.tiktok.com/@brand_x', '@brand_x']);
eq('tiktok video → its profile', d('https://www.tiktok.com/@brand/video/7715566325514489118'), ['tiktok', 'https://www.tiktok.com/@brand', '@brand']);
throws('tiktok short link', () => detectChannel('https://vm.tiktok.com/ZMabc/'), /profile link/);
eq('youtube handle', d('https://youtube.com/@MrBeast'), ['youtube', 'https://www.youtube.com/@mrbeast', '@mrbeast']);
eq('youtube handle tab', d('https://m.youtube.com/@MrBeast/shorts'), ['youtube', 'https://www.youtube.com/@mrbeast', '@mrbeast']);
eq('youtube channel id keeps case', d('https://www.youtube.com/channel/UCX6OQ3DkcsbYNE6H8uQQuVA/videos'), [
  'youtube',
  'https://www.youtube.com/channel/UCX6OQ3DkcsbYNE6H8uQQuVA',
  'UCX6OQ3DkcsbYNE6H8uQQuVA',
]);
eq('youtube /c/', d('https://www.youtube.com/c/SomeName'), ['youtube', 'https://www.youtube.com/c/somename', 'somename']);
throws('youtube video', () => detectChannel('https://www.youtube.com/watch?v=abcdefghijk'), /one video/);
throws('youtube short', () => detectChannel('https://youtube.com/shorts/abcdefghijk'), /one video/);
throws('youtu.be', () => detectChannel('https://youtu.be/abcdefghijk'), /one video/);
eq('instagram', d('https://www.instagram.com/NatGeo/?hl=en'), ['instagram', 'https://www.instagram.com/natgeo/', '@natgeo']);
eq('instagram reels tab', d('instagram.com/natgeo/reels/'), ['instagram', 'https://www.instagram.com/natgeo/', '@natgeo']);
throws('instagram reel', () => detectChannel('https://www.instagram.com/reel/C0abcdEF12/'), /one video/);
eq('facebook page', d('https://www.facebook.com/NatGeo'), ['facebook', 'https://www.facebook.com/natgeo', 'natgeo']);
eq('facebook page reels', d('https://m.facebook.com/natgeo/reels/'), ['facebook', 'https://www.facebook.com/natgeo', 'natgeo']);
eq('facebook profile.php', d('https://www.facebook.com/profile.php?id=100064&sk=reels_tab'), ['facebook', 'https://www.facebook.com/profile.php?id=100064', '100064']);
eq('facebook people', d('https://www.facebook.com/people/Some-Shop/100089/'), ['facebook', 'https://www.facebook.com/profile.php?id=100089', '100089']);
throws('facebook reel', () => detectChannel('https://www.facebook.com/reel/123456789012'), /one video/);
throws('words, not a link', () => detectChannel('hello world'), /not a link/);
throws('one word, not a link', () => detectChannel('helloworld'), /not a link/);
throws('facebook watch', () => detectChannel('https://www.facebook.com/watch/?v=123456789012'), /one video/);
throws('other host', () => detectChannel('https://vimeo.com/user1'), /Only TikTok, YouTube/);
throws('not a link', () => detectChannel('hello world'), /not a link/);
throws('empty', () => detectChannel('  '), /Paste/);
eq('listing urls youtube', listingUrls({ platform: 'youtube', url: 'https://www.youtube.com/@x' }), ['https://www.youtube.com/@x/shorts', 'https://www.youtube.com/@x/videos']);
eq('listing urls tiktok', listingUrls({ platform: 'tiktok', url: 'https://www.tiktok.com/@x' }), ['https://www.tiktok.com/@x']);

// ── Video ids ──
eq('yt watch', videoIdFromUrl('https://www.youtube.com/watch?v=6C-xmYnZ_Rc&t=3'), { platform: 'youtube', id: '6C-xmYnZ_Rc' });
eq('yt shorts', videoIdFromUrl('https://youtube.com/shorts/pFWvGjPg9Us?feature=share'), { platform: 'youtube', id: 'pFWvGjPg9Us' });
eq('yt short link', videoIdFromUrl('https://youtu.be/pFWvGjPg9Us'), { platform: 'youtube', id: 'pFWvGjPg9Us' });
eq('tiktok video', videoIdFromUrl('https://www.tiktok.com/@a/video/7715566325514489118?is_from_webapp=1'), { platform: 'tiktok', id: '7715566325514489118' });
eq('ig reel', videoIdFromUrl('https://www.instagram.com/reel/C0abcdEF12/?igsh=x'), { platform: 'instagram', id: 'C0abcdEF12' });
eq('ig post', videoIdFromUrl('https://www.instagram.com/natgeo/p/C0abcdEF12/'), { platform: 'instagram', id: 'C0abcdEF12' });
eq('fb reel', videoIdFromUrl('https://www.facebook.com/reel/1234567890123'), { platform: 'facebook', id: '1234567890123' });
eq('fb watch', videoIdFromUrl('https://www.facebook.com/watch/?v=1234567890123'), { platform: 'facebook', id: '1234567890123' });
eq('fb page video', videoIdFromUrl('https://www.facebook.com/natgeo/videos/some-title/1234567890123/'), { platform: 'facebook', id: '1234567890123' });
eq('fb share link has no id', videoIdFromUrl('https://www.facebook.com/share/r/abcDEF/'), { platform: 'facebook', id: null });
eq('unknown host', videoIdFromUrl('https://vimeo.com/123'), null);
eq('clean url', cleanVideoUrl('https://www.youtube.com/watch?v=abc123def45&si=track#t=1'), 'https://www.youtube.com/watch?v=abc123def45');
eq('clean url ig', cleanVideoUrl('https://www.instagram.com/reel/C0abc/?igsh=xyz'), 'https://www.instagram.com/reel/C0abc/');

// ── Scores ──
const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const r = rescore([
  { id: 'a', views: 1000, at: day(1) },
  { id: 'b', views: 1200, at: day(2) },
  { id: 'c', views: 10000, at: day(3) },
  { id: 'd', views: 900, at: day(4) },
  { id: 'e', views: null, at: day(5) },
]);
eq('median of latest', r.medianViews, 1100);
eq('outlier ×9.09', r.scores.get('c'), { score: 9.09, outlier: true });
eq('usual video', r.scores.get('a'), { score: 0.91, outlier: false });
eq('no views, no score', r.scores.get('e'), { score: null, outlier: false });
const w = rescore(
  [
    { id: 'old', views: 1_000_000, at: day(1) },
    { id: 'n1', views: 100, at: day(10) },
    { id: 'n2', views: 300, at: day(11) },
  ],
  2,
);
eq('median window: latest only', w.medianViews, 200);
eq('old video scored against the latest median', w.scores.get('old'), { score: 5000, outlier: true });
eq('exactly 3× is an outlier', rescore([{ id: 'x', views: 300, at: day(1) }, { id: 'y', views: 100, at: day(2) }, { id: 'z', views: 100, at: day(3) }]).scores.get('x'), { score: 3, outlier: true });
eq('no views at all', rescore([{ id: 'x', views: null, at: day(1) }]).medianViews, null);

// ── One stats row per video per day ──
const morning = new Date(2026, 11, 15, 8, 0);
const evening = new Date(2026, 11, 15, 21, 30);
const tomorrow = new Date(2026, 11, 16, 0, 5);
eq('same day', sameDay(morning, evening), true);
eq('next day', sameDay(evening, tomorrow), false);
const last = { id: 's1', at: morning, views: 100, likes: 10, comments: 1 };
eq('nothing to write', planStat(last, { views: null }, evening), null);
eq('first row', planStat(null, { views: 5 }, morning), { action: 'insert', values: { at: morning, views: 5, likes: null, comments: null } });
eq('later today: update, keep unread numbers', planStat(last, { views: 150 }, evening), {
  action: 'update',
  id: 's1',
  values: { at: evening, views: 150, likes: 10, comments: 1 },
});
eq('tomorrow: new row', planStat(last, { views: 200, likes: 20, comments: 2 }, tomorrow), {
  action: 'insert',
  values: { at: tomorrow, views: 200, likes: 20, comments: 2 },
});

// ── What a scan reads ──
const v = (platformId: string, publishedAt: Date | null, views: number | null = null) => ({ platformId, publishedAt, views, title: platformId });
eq('merge by id: first wins, later fills', mergeById([[v('a', null, null)], [v('a', day(3), 50), v('b', day(1), 7)]]), [v('a', day(3), 50), v('b', day(1), 7)]);
eq(
  'newest first, undated last in listed order',
  newestFirst([v('u1', null), v('old', day(1)), v('u2', null), v('new', day(9))]).map((x) => x.platformId),
  ['new', 'old', 'u1', 'u2'],
);
const now = new Date(Date.UTC(2026, 11, 15, 12));
const H = 3_600_000;
eq(
  'due for scan: never first, then oldest, fresh skipped, at most N',
  dueForScan(
    [
      { id: 'fresh', lastScanAt: new Date(now.getTime() - 2 * H) },
      { id: 'old', lastScanAt: new Date(now.getTime() - 30 * H) },
      { id: 'never', lastScanAt: null },
      { id: 'older', lastScanAt: new Date(now.getTime() - 50 * H) },
    ],
    now,
    24 * H,
    2,
  ).map((c) => c.id),
  ['never', 'older'],
);
eq(
  'tiktok entry',
  fromRaw(
    {
      id: '7715566325514489118',
      url: 'https://www.tiktok.com/@k/video/7715566325514489118',
      title: 'Less explaining.\n More creating.',
      view_count: 1600000,
      like_count: 83700,
      comment_count: 3611,
      duration: 51,
      timestamp: 1796420281,
      thumbnails: [{ id: 'cover', url: 'https://p16.example/cover.jpg' }, { id: 'dynamicCover', url: 'https://p16.example/dyn.jpg' }],
    },
    'tiktok',
  ),
  {
    platformId: '7715566325514489118',
    url: 'https://www.tiktok.com/@k/video/7715566325514489118',
    title: 'Less explaining. More creating.',
    durationS: 51,
    publishedAt: new Date(1796420281000),
    thumbnailUrl: 'https://p16.example/cover.jpg',
    views: 1600000,
    likes: 83700,
    comments: 3611,
  },
);
eq(
  'youtube short entry (no numbers in the list)',
  fromRaw({ id: 'pFWvGjPg9Us', url: 'https://www.youtube.com/shorts/pFWvGjPg9Us', title: 'Cut it', thumbnails: [{ url: 'https://i.ytimg.com/a.jpg', width: 405 }] }, 'youtube'),
  { platformId: 'pFWvGjPg9Us', url: 'https://www.youtube.com/shorts/pFWvGjPg9Us', title: 'Cut it', durationS: null, publishedAt: null, thumbnailUrl: 'https://i.ytimg.com/a.jpg', views: null, likes: null, comments: null },
);
eq('upload_date only', fromRaw({ id: 'x', webpage_url: 'https://youtube.com/watch?v=x', upload_date: '20261201' }, 'youtube')?.publishedAt, new Date(Date.UTC(2026, 11, 1)));
eq('no id', fromRaw({ title: 'x' }, 'tiktok'), null);

// ── Tags: status changes ──
eq('link from planned', nextStatus('planned', 'link'), 'published');
eq('link from skipped', nextStatus('skipped', 'link'), 'published');
eq('unlink published → planned', nextStatus('published', 'unlink'), 'planned');
eq('unlink skipped stays skipped', nextStatus('skipped', 'unlink'), 'skipped');
eq('skip planned', nextStatus('planned', 'skip'), 'skipped');
eq('skip published refused', nextStatus('published', 'skip'), null);
eq('plan skipped', nextStatus('skipped', 'plan'), 'planned');
eq('plan published refused', nextStatus('published', 'plan'), null);

// ── Caption, hashtags, planned time ──
eq('hashtags normalized', cleanHashtags('summer, #linen  #Summer ##shirt'), '#summer #linen #shirt');
eq('hashtags empty', cleanHashtags('  , # '), null);
eq('caption trimmed', cleanCaption('  Hello\r\nworld  '), 'Hello\nworld');
eq('caption empty', cleanCaption('   '), null);
eq('caption capped', cleanCaption('x'.repeat(3000))?.length, 2200);
eq('plannedAt left out', readPlannedAt(undefined), undefined);
eq('plannedAt cleared', readPlannedAt(''), null);
eq('plannedAt ISO', (readPlannedAt('2026-12-18T03:00:00.000Z') as Date).toISOString(), '2026-12-18T03:00:00.000Z');
eq('plannedAt bad', typeof (readPlannedAt('next tuesday') as { error?: string }).error, 'string');

// ── The import's channel column ──
const own: ChannelRef[] = [
  { id: 'a', platform: 'tiktok', url: 'https://www.tiktok.com/@ourbrand', handle: '@ourbrand', name: 'Our Brand' },
  { id: 'b', platform: 'youtube', url: 'https://www.youtube.com/@ourbrand', handle: '@ourbrand', name: null },
  { id: 'c', platform: 'instagram', url: 'https://www.instagram.com/shopvn/', handle: '@shopvn', name: 'Shop VN' },
];
eq('empty cell', matchChannelCell('', own), { ids: [], problems: [] });
eq('one handle', matchChannelCell('@shopvn', own), { ids: ['c'], problems: [] });
eq('handle without @, any case', matchChannelCell('ShopVN', own), { ids: ['c'], problems: [] });
eq('by name', matchChannelCell('Shop VN', own), { ids: ['c'], problems: [] });
eq('links, several with |', matchChannelCell('https://www.tiktok.com/@OurBrand?lang=en | youtube.com/@ourbrand/shorts', own), { ids: ['a', 'b'], problems: [] });
eq('platform prefix picks one', matchChannelCell('TikTok @ourbrand|yt:@ourbrand', own), { ids: ['a', 'b'], problems: [] });
eq('same twice once', matchChannelCell('@shopvn | shopvn', own).ids, ['c']);
eq('ambiguous handle', matchChannelCell('@ourbrand', own).problems.length, 1);
eq('ambiguous says how', /fits several/.test(matchChannelCell('@ourbrand', own).problems[0]), true);
eq('unknown handle', matchChannelCell('@nobody', own), { ids: [], problems: ['unknown channel "@nobody" (not one of Our channels on Channels)'] });
eq('unknown link', matchChannelCell('https://www.tiktok.com/@rival', own).problems.length, 1);
eq('video link is a problem', /one video/.test(matchChannelCell('https://www.youtube.com/watch?v=abcdefghijk', own).problems[0] ?? ''), true);
eq('known and unknown', matchChannelCell('@shopvn | @nobody', own), { ids: ['c'], problems: ['unknown channel "@nobody" (not one of Our channels on Channels)'] });

// The file's Channel column is read (English and Vietnamese header).
const csv = (header: string, cell: string) =>
  readImport(Buffer.from(`Video link,Product name,${header}\r\nhttps://www.tiktok.com/@s/video/7300000000000000000,Mug,${cell}\r\n`), 'f.csv').rows[0];
eq('channel column', csv('Channel', '@shopvn').channelText, '@shopvn');
eq('kênh column', csv('Kênh', '"@a | @b"').channelText, '@a | @b');
eq('no channel column', readImport(Buffer.from('Video link,Product name\r\nhttps://www.tiktok.com/@s/video/7300000000000000000,Mug\r\n'), 'f.csv').rows[0].channelText, '');
eq('sample has the channel column', readImport(Buffer.from(SAMPLE_CSV), 'sample.csv').rows.map((r) => r.channelText), ['@ourbrand', 'https://www.tiktok.com/@ourbrand | https://www.youtube.com/@ourbrand']);
eq('sample: no unused columns', readImport(Buffer.from(SAMPLE_CSV), 'sample.csv').problems, []);

// ── Who sees what ──
const owner = { id: 'o', role: 'owner' as const };
const member = { id: 'm', role: 'member' as const };
eq('owner sees any video', videoVisible(owner, { createdBy: 'x', channelIds: [] }, []), true);
eq('no sign-in sees any video', videoVisible(null, { createdBy: null, channelIds: [] }, []), true);
eq('member sees theirs', videoVisible(member, { createdBy: 'm', channelIds: [] }, []), true);
eq('member sees their channel’s', videoVisible(member, { createdBy: 'x', channelIds: ['a', 'c'] }, ['c']), true);
eq('member does not see others’', videoVisible(member, { createdBy: 'x', channelIds: ['a'] }, ['c']), false);
eq('member does not see untagged old ones', videoVisible(member, { createdBy: null, channelIds: [] }, ['c']), false);
eq('member sees competitors', channelVisible(member, { id: 'r', kind: 'competitor' }, []), true);
eq('member sees our channel they manage', channelVisible(member, { id: 'a', kind: 'own' }, ['a']), true);
eq('member does not see our other channels', channelVisible(member, { id: 'b', kind: 'own' }, ['a']), false);
eq('owner sees all channels', channelVisible(owner, { id: 'b', kind: 'own' }, []), true);
eq('managed first', managedFirst([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['c']).map((c) => [c.id, c.managed]), [['c', true], ['a', false], ['b', false]]);

// ── Library: custom range, chips ──
eq('day read', readDay('2026-12-01'), '2026-12-01');
eq('day bad', readDay('12/01/2026'), null);
const r1 = dayRange('2026-12-10', '2026-12-01');
eq('range swapped', [r1.start?.getDate(), r1.end?.getDate()], [1, 11]);
eq('range open end', dayRange('2026-12-10', null).end, null);
const chip = (x: Partial<TargetChip>): TargetChip => ({ id: '1', channelId: 'a', platform: 'tiktok', channel: '@x', status: 'planned', plannedAt: null, url: null, views: null, ...x });
const fmt = (n: number | null) => (n == null ? '–' : n >= 1000 ? `${n / 1000}K` : String(n));
eq('chip to post', chipText(chip({ plannedAt: '2026-12-18T03:00:00Z' }), fmt, () => '18 Dec 10:00'), 'TikTok @x · to post · 18 Dec 10:00');
eq('chip posted', chipText(chip({ status: 'published', views: 25000 }), fmt, () => ''), 'TikTok @x · posted · 25K views');
eq('chip skipped', chipText(chip({ status: 'skipped' }), fmt, () => ''), 'TikTok @x · skipped');
eq(
  'chips order',
  sortChips([chip({ id: 'p', status: 'published' }), chip({ id: 'late', plannedAt: '2026-12-20T00:00:00Z' }), chip({ id: 's', status: 'skipped' }), chip({ id: 'none' }), chip({ id: 'soon', plannedAt: '2026-12-18T00:00:00Z' })]).map((c) => c.id),
  ['soon', 'late', 'none', 'p', 's'],
);

console.log(`${passed} passed, ${failed} failed.`);
if (failed) process.exit(1);
console.log('OK');
