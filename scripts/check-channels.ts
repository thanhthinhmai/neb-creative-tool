/**
 * Checks the pure parts of /channels (lib/channels): which platform a link is
 * on and how it is written, video ids from links, scores against the median,
 * one stats row per video per day, merging and ordering what a scan reads;
 * videos tagged to our channels (lib/channels/rules.ts): the import's channel
 * column, who sees what, a tag's status changes, hashtags and planned times;
 * part B: matching scanned posts to app videos, notices sent once, weeks of the
 * calendar and the report, the same video twice on one platform.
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
import { duplicateText, duplicateWarnings, type DupChannel } from '../lib/channels/rules';
import { lengthMismatch, MATCH_MIN, scoreMatch, suggestMatches, wordOverlap, words, type MatchCandidate } from '../lib/channels/match';
import { digestText, localDay, noticeKey, outlierText, pickOutliers, readyText, OUTLIERS_PER_SCAN } from '../lib/channels/noticeText';
import { byDay, dayKey, readDayKey, shiftAnchor, viewDays, viewRange, viewTitle, weekStart } from '../lib/channels/calendar';
import { adKindOf, groupPosts, medianOf, readRange, verdictOf, weeklyGains, weeksOf } from '../lib/channels/report';
import { cardDate, channelPickLabel, chipWhen, compact } from '../lib/channels/format';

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
  ['p', 'soon', 'late', 'none', 's'],
);
eq(
  'posted chip never behind +N: in the first two',
  sortChips([chip({ id: 'a', plannedAt: '2026-12-18T00:00:00Z' }), chip({ id: 'b', plannedAt: '2026-12-19T00:00:00Z' }), chip({ id: 'p', status: 'published' })]).slice(0, 2).map((c) => c.id),
  ['p', 'a'],
);
{
  const at = new Date(2026, 11, 16, 19, 30).toISOString();
  eq('chip time short, day first', chipWhen(at), '16/12 19:30');
  eq('card date same style', cardDate(at), '16/12/2026');
  eq('chip text with time', chipText(chip({ plannedAt: at }), compact, chipWhen).endsWith('· to post · 16/12 19:30'), true);
}

eq(
  'picker label shows the handle',
  [
    channelPickLabel({ platform: 'tiktok', handle: '@shopvn', name: 'Shop VN' }),
    channelPickLabel({ platform: 'tiktok', handle: '@shopvn', name: null }),
    channelPickLabel({ platform: 'youtube', handle: '@shopvn', name: 'shopvn' }),
  ],
  ['TikTok · Shop VN (@shopvn)', 'TikTok · @shopvn', 'YouTube · @shopvn'],
);

// ── Part B: auto-matching scanned posts to app videos ──
eq('words: lower case, 3+ letters, no common words, once', words('Linen Shirt #summer — the BEST linen shirt 2026!'), ['linen', 'shirt', 'summer']);
eq('words: Vietnamese kept whole', words('Áo sơ mi linen mùa hè'), ['linen', 'mùa']);
eq('overlap share of the smaller set', wordOverlap('linen shirt', 'Linen shirt for men — new drop').share, 1);
eq('overlap none', wordOverlap('cat video', 'linen shirt').common, []);
const D = (s: string) => new Date(s);
const cand = (x: Partial<MatchCandidate>): MatchCandidate => ({ runId: 'r1', targetId: 't1', plannedAt: D('2026-12-18T10:00:00Z'), durationS: 21, text: 'Linen shirt summer', ...x });
const post = { publishedAt: D('2026-12-18T12:00:00Z'), durationS: 21.3, title: 'Linen shirt for summer #linen' };
const best = scoreMatch(post, cand({}))!;
eq('same day, same length, same words: high', best.score > 0.9, true);
eq('reasons say why', best.reasons, ['posted on its planned day', 'length 21s vs 21s', '3 words in common (linen, shirt, summer)']);
eq('outside ±3 days: never', scoreMatch({ ...post, publishedAt: D('2026-12-22T12:00:00Z') }, cand({})), null);
eq('2 days later still scores', (scoreMatch({ ...post, publishedAt: D('2026-12-20T10:00:00Z') }, cand({}))?.score ?? 0) >= MATCH_MIN, true);
eq('reason: days after', scoreMatch({ ...post, publishedAt: D('2026-12-20T10:00:00Z') }, cand({}))!.reasons[0], 'posted 2 days after its planned time');
eq('length a bit off adds less', scoreMatch(post, cand({ durationS: 25 }))!.score < best.score, true);
eq('clear length mismatch: never (51 s post, 11 s video, same day, same words)', scoreMatch({ ...post, durationS: 51 }, cand({ durationS: 11 })), null);
eq('mismatch rule: max(3 s, 35%)', [lengthMismatch(10, 13), lengthMismatch(10, 16), lengthMismatch(5, 8.5), lengthMismatch(60, 40), lengthMismatch(60, 38), lengthMismatch(null, 50), lengthMismatch(0, 50)], [false, true, true, false, true, false, false]);
eq('date alone: never (same day, length unknown, no words)', scoreMatch({ ...post, title: 'cat', durationS: null }, cand({})), null);
eq('date alone: never (same day, length a quarter off, no words)', scoreMatch({ ...post, title: 'cat', durationS: 27 }, cand({ durationS: 21 })), null);
eq('date + length: suggested', suggestMatches({ ...post, title: 'cat' }, [cand({})]).map((m) => m.runId), ['r1']);
eq('date + words, length unknown: suggested', suggestMatches({ ...post, durationS: null }, [cand({ durationS: null })]).map((m) => m.runId), ['r1']);
eq('closer date wins', scoreMatch(post, cand({}))!.score > scoreMatch({ ...post, publishedAt: D('2026-12-20T12:00:00Z') }, cand({}))!.score, true);
eq('no planned time: words and length alone can suggest', (scoreMatch(post, cand({ plannedAt: null }))?.score ?? 0) >= MATCH_MIN, true);
eq('no planned time and nothing in common: not suggested', suggestMatches({ ...post, title: 'cat' }, [cand({ plannedAt: null, durationS: 90 })]), []);
eq(
  'best first, each run once, at most 2',
  suggestMatches(post, [
    cand({ runId: 'far', plannedAt: D('2026-12-20T20:00:00Z'), text: 'other' }),
    cand({ runId: 'r1', targetId: 'a' }),
    cand({ runId: 'r1', targetId: 'b', plannedAt: D('2026-12-17T10:00:00Z') }),
    cand({ runId: 'mid', plannedAt: D('2026-12-19T10:00:00Z') }),
  ]).map((m) => [m.runId, m.targetId]),
  [['r1', 'a'], ['mid', 't1']],
);

// ── Part B: notices sent once ──
eq('ready key per tag', noticeKey.ready('t1'), 'ready:t1');
eq('outlier key per video', noticeKey.outlier('v9'), 'outlier:v9');
eq('digest key per brand per day', noticeKey.digest('b1', localDay(new Date(2026, 11, 18, 23, 30))), 'digest:b1:2026-12-18');
eq('keys differ by kind', new Set([noticeKey.ready('x'), noticeKey.outlier('x')]).size, 2);
const tt = { platform: 'tiktok' as const, handle: '@brand', name: null };
eq(
  'ready text',
  readyText({ channel: tt, video: 'Linen shirt', managers: ['alice', 'bob'], plannedAt: null, link: '/channels/c1' }),
  'Ready to post on TikTok @brand: “Linen shirt” (managers: alice, bob) · no time planned. /channels/c1',
);
eq('ready text, no manager', readyText({ channel: tt, video: 'A', managers: [], plannedAt: null, link: '/x' }).includes('(no manager yet)'), true);
eq(
  'outlier text',
  outlierText({ channel: { platform: 'youtube', handle: '@rival', name: 'Rival' }, title: 'Big hit', views: 120000, score: 6.27, url: 'https://youtu.be/x' }),
  'New outlier on YouTube Rival (@rival): “Big hit” — 120K views, ×6.2 median. https://youtu.be/x',
);
eq('digest: nothing planned, nothing sent', digestText([], '/c'), null);
eq('digest groups by channel', digestText([{ channel: tt, video: 'B', plannedAt: new Date(2026, 11, 18, 15, 0) }, { channel: tt, video: 'A', plannedAt: new Date(2026, 11, 18, 10, 0) }], '/c'), 'To post today (2) — TikTok @brand: 10:00 “A”, 15:00 “B”. /c');
const scanAt = new Date('2026-12-15T12:00:00Z');
const o = (id: string, score: number, daysAgo: number) => ({ id, score, at: new Date(scanAt.getTime() - daysAgo * 86_400_000) });
eq('first scan: remembered, nothing sent', pickOutliers([o('a', 5, 1)], new Set(), scanAt, true), { send: [], remember: [o('a', 5, 1)] });
eq('told before: never again', pickOutliers([o('a', 5, 1)], new Set(['a']), scanAt, false), { send: [], remember: [] });
eq('old outlier: remembered, not sent', pickOutliers([o('old', 9, 40), o('new', 4, 2)], new Set(), scanAt, false).send.map((x) => x.id), ['new']);
eq('best first, capped', pickOutliers(Array.from({ length: 8 }, (_, i) => o(`v${i}`, i, 1)), new Set(), scanAt, false).send.length, OUTLIERS_PER_SCAN);
eq('past the cap: remembered', pickOutliers(Array.from({ length: 8 }, (_, i) => o(`v${i}`, i, 1)), new Set(), scanAt, false).remember.length, 8 - OUTLIERS_PER_SCAN);

// ── Part B: weeks (calendar and report) ──
eq('week starts Monday', dayKey(weekStart(new Date(2026, 11, 20, 18))), '2026-12-14');
eq('Monday is its own week', dayKey(weekStart(new Date(2026, 11, 14, 0, 5))), '2026-12-14');
eq('week view: 7 days Mon–Sun', viewDays('week', new Date(2026, 11, 17)).map(dayKey), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
const m = viewDays('month', new Date(2026, 11, 17));
eq('month view: whole weeks', [m.length % 7, dayKey(m[0]), dayKey(m[m.length - 1])], [0, '2026-11-30', '2027-01-03']);
eq('range end is the day after', dayKey(viewRange('week', new Date(2026, 11, 17)).to), '2026-12-21');
eq('next month', dayKey(shiftAnchor('month', new Date(2026, 11, 31), 1)), '2027-01-01');
eq('previous week', dayKey(shiftAnchor('week', new Date(2026, 11, 17), -1)), '2026-12-10');
eq('week title across years', viewTitle('week', new Date(2026, 11, 30)), '28 Dec 2026 – 3 Jan 2027');
eq('day key read', readDayKey('2026-02-30'), null);
const local = (y: number, mo: number, d: number, h: number) => new Date(y, mo, d, h).toISOString();
const grouped = byDay([{ plannedAt: local(2026, 11, 18, 15) }, { plannedAt: null }, { plannedAt: local(2026, 11, 18, 9) }, { plannedAt: local(2026, 11, 19, 1) }]);
eq('by local day, in time order, no time left out', [...grouped.entries()].map(([k, v]) => [k, v.length]), [['2026-12-18', 2], ['2026-12-19', 1]]);
eq('first of the day first', new Date(grouped.get('2026-12-18')![0].plannedAt!).getHours(), 9);
eq('report weeks', weeksOf(new Date(2026, 11, 1), new Date(2026, 11, 15, 12)), ['2026-11-30', '2026-12-07', '2026-12-14']);
const gains = weeklyGains(
  [
    // older video: counting starts at its last row before the range
    { since: new Date(2026, 10, 1), stats: [{ at: new Date(2026, 10, 30, 9), views: 1000 }, { at: new Date(2026, 11, 2, 9), views: 1500 }, { at: new Date(2026, 11, 9, 9), views: 1400 }, { at: new Date(2026, 11, 10, 9), views: 2000 }] },
    // new in the range: its first row counts in full
    { since: new Date(2026, 11, 8), stats: [{ at: new Date(2026, 11, 8, 9), views: 300 }, { at: new Date(2026, 11, 14, 9), views: 800 }] },
    // older, first seen in the range: its first row is only the start
    { since: new Date(2026, 9, 1), stats: [{ at: new Date(2026, 11, 3, 9), views: 50000 }, { at: new Date(2026, 11, 4, 9), views: 50100 }] },
  ],
  new Date(2026, 11, 1),
  new Date(2026, 11, 15, 12),
);
eq('views gained by week (falls count as nothing)', [...gains.entries()], [['2026-11-30', 600], ['2026-12-07', 900], ['2026-12-14', 500]]);
eq('median odd/even', [medianOf([3, null, 1, 2]), medianOf([1, 2, 3, 10]), medianOf([])], [2, 3, null]);
eq(
  'grouped posts',
  groupPosts([{ key: 'UGC', views: 100 }, { key: 'Social', views: 50 }, { key: 'UGC', views: 300 }, { key: 'Social', views: null }]),
  [{ key: 'UGC', posts: 2, totalViews: 400, medianViews: 200, medianScore: null, outliers: 0 }, { key: 'Social', posts: 2, totalViews: 50, medianViews: 50, medianScore: null, outliers: 0 }],
);
eq(
  'grouped posts: ×median and outliers',
  groupPosts([{ key: 'A', views: 900, score: 3, outlier: true }, { key: 'A', views: 100, score: 0.5 }, { key: 'A', views: 200, score: 1 }]).map((r) => [r.medianScore, r.outliers]),
  [[1, 1]],
);
eq('verdict: works, weak, too few, middling', [verdictOf([2, 1.6, 1.5]), verdictOf([0.2, 0.5, 3]), verdictOf([5, 5]), verdictOf([1, 1, 1, null])], ['works', 'weak', null, null]);
eq('ad kind', [adKindOf('ugc', 'social'), adKindOf(null, 'nova'), adKindOf(null, 'upload')], ['UGC', 'VSL (script)', 'Edit video']);
eq('range read', [readRange('7'), readRange('90'), readRange('12'), readRange(undefined)], [7, 90, 30, 30]);

// ── Part B: the same video twice on one platform ──
const ch = (id: string, platform: DupChannel['platform'], label: string): DupChannel => ({ id, platform, label });
const x = ch('x', 'tiktok', '@x');
const y = ch('y', 'tiktok', '@y');
const yt = ch('z', 'youtube', '@z');
eq('posted on @x, tagging @y', duplicateWarnings([y], [{ channel: x, status: 'published' }]).map(duplicateText), ['This video is already on TikTok @x — post it again on @y?']);
eq('planned for @x, tagging @y', duplicateWarnings([y], [{ channel: x, status: 'planned' }]).map(duplicateText), ['This video is already planned for TikTok @x — post it again on @y?']);
eq('other platform: fine', duplicateWarnings([yt], [{ channel: x, status: 'published' }]), []);
eq('skipped does not count', duplicateWarnings([y], [{ channel: x, status: 'skipped' }]), []);
eq('already tagged there: nothing new', duplicateWarnings([x], [{ channel: x, status: 'planned' }]), []);
eq('two new on one platform', duplicateWarnings([x, yt, y], []).map((w) => [w.on.id, w.again.id]), [['x', 'y']]);

console.log(`${passed} passed, ${failed} failed.`);
if (failed) process.exit(1);
console.log('OK');
