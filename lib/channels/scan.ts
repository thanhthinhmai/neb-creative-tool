import { ytdlp } from '../social/discover';
import { LISTABLE, PLATFORM_LABEL, listingUrls, videoIdFromUrl, type Platform } from './platform';
import { fillNulls, mergeById, newestFirst } from './score';
import { listViaMeta } from './meta/read';
import { sourceFor } from './meta/connect';
import { listViaSc, readVideoSc, scConfigured } from './scrapecreators';

/**
 * Reading a channel's videos and their numbers with yt-dlp: the list only,
 * nothing downloaded, never signed in (lib/social/discover.ts).
 *   TikTok     the profile list has views, likes, comments, duration, date, cover.
 *   YouTube    the /videos tab has views and duration (and an approximate date);
 *              the /shorts tab has ids and titles only, so each Short is read on
 *              its own (a few at a time) for its numbers and date.
 *   Instagram, Facebook   the list needs a signed-in account: read through Meta's API
 *              when connected (Settings › Meta app, lib/channels/meta/read.ts); else through
 *              ScrapeCreators when its key is saved (lib/channels/scrapecreators.ts); else
 *              Meta's Business Discovery (Instagram, no views); else the scan fails with a
 *              message saying so, and videos are added by link instead.
 */

export interface ScannedVideo {
  platformId: string;
  url: string;
  title: string;
  durationS: number | null;
  publishedAt: Date | null;
  thumbnailUrl: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
}

export interface Listing {
  /** The channel's display name, when the site gives it. */
  name: string | null;
  followers: number | null;
  videos: ScannedVideo[];
}

/** The fields yt-dlp may give for a video (flat list entry or one video). */
export interface RawVideo {
  id?: unknown;
  url?: unknown;
  webpage_url?: unknown;
  title?: unknown;
  description?: unknown;
  view_count?: unknown;
  like_count?: unknown;
  comment_count?: unknown;
  duration?: unknown;
  timestamp?: unknown;
  release_timestamp?: unknown;
  upload_date?: unknown;
  thumbnail?: unknown;
  thumbnails?: unknown;
  channel?: unknown;
  uploader?: unknown;
  channel_follower_count?: unknown;
}

const LIST_TIMEOUT_MS = 120_000;
const VIDEO_TIMEOUT_MS = 60_000;
/** Shorts read one by one at once. */
const PARALLEL = 4;

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : null);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');

function pickThumb(r: RawVideo): string | null {
  if (str(r.thumbnail).startsWith('http')) return str(r.thumbnail);
  const list = Array.isArray(r.thumbnails) ? (r.thumbnails as { url?: unknown; width?: unknown; id?: unknown }[]) : [];
  const ok = list.filter((t) => str(t.url).startsWith('http'));
  // TikTok names its still "cover"; YouTube lists sizes — the widest up to 720 is plenty for a row.
  const cover = ok.find((t) => t.id === 'cover');
  if (cover) return str(cover.url);
  const sized = ok.filter((t) => typeof t.width === 'number' && (t.width as number) <= 720).sort((a, b) => (b.width as number) - (a.width as number));
  return str((sized[0] ?? ok[0])?.url) || null;
}

function dateOf(r: RawVideo): Date | null {
  const ts = num(r.timestamp) ?? num(r.release_timestamp);
  if (ts) return new Date(ts * 1000);
  const d = str(r.upload_date);
  return /^\d{8}$/.test(d) ? new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8))) : null;
}

/** One yt-dlp entry → a video row; null when it has no id or link. Pure. */
export function fromRaw(r: RawVideo, platform: Platform): ScannedVideo | null {
  const id = r.id == null ? '' : String(r.id);
  if (!id) return null;
  let url = str(r.webpage_url) || str(r.url);
  if (!/^https?:\/\//.test(url)) url = platform === 'youtube' ? `https://www.youtube.com/watch?v=${id}` : '';
  if (!url) return null;
  const title = (str(r.title) || str(r.description)).replace(/\s+/g, ' ').trim().slice(0, 300);
  return {
    platformId: id,
    url,
    title,
    durationS: typeof r.duration === 'number' && Number.isFinite(r.duration) ? r.duration : null,
    publishedAt: dateOf(r),
    thumbnailUrl: pickThumb(r),
    views: num(r.view_count),
    likes: num(r.like_count),
    comments: num(r.comment_count),
  };
}

/** Why a channel on this platform could not be listed, said for the person. */
export function signInMessage(platform: Platform): string {
  return `${PLATFORM_LABEL[platform]} shows a profile's videos only to a signed-in account, and the app never signs in. Our own channels read by themselves once connected in Settings › Meta app, any public profile once a ScrapeCreators key is saved in Settings › ScrapeCreators; otherwise add videos by link and update their numbers by hand.`;
}

async function listOne(url: string, max: number, extra: string[]): Promise<{ top: RawVideo; entries: RawVideo[] }> {
  const out = await ytdlp(['--flat-playlist', '-I', `1:${max}`, ...extra, '-J', url], LIST_TIMEOUT_MS);
  let j: RawVideo & { entries?: unknown };
  try {
    j = JSON.parse(out);
  } catch {
    throw new Error('The list could not be read.');
  }
  return { top: j, entries: Array.isArray(j.entries) ? (j.entries as RawVideo[]) : [] };
}

/** Run `fn` over `xs`, `n` at a time. */
async function mapLimit<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, xs.length) }, async () => {
      while (next < xs.length) {
        const i = next++;
        out[i] = await fn(xs[i]);
      }
    }),
  );
  return out;
}

const FIELDS =
  '%(.{id,webpage_url,url,title,description,view_count,like_count,comment_count,duration,timestamp,release_timestamp,upload_date,thumbnail,channel,uploader,channel_follower_count})j';

/** One video by its link: its numbers now, the channel's name and followers when given. Throws with a message for the person. */
export async function readVideo(link: string): Promise<{ video: ScannedVideo; channelName: string | null; followers: number | null }> {
  const parsed = videoIdFromUrl(link);
  if (!parsed) throw new Error('Paste the full link of the video (https://…).');
  let viaSc = false;
  const out = await ytdlp(['--skip-download', '--no-playlist', '--ignore-no-formats-error', '--print', FIELDS, link], VIDEO_TIMEOUT_MS).catch((err: Error) => {
    // Instagram and Facebook: ScrapeCreators reads the video when its key is saved.
    if (!LISTABLE[parsed.platform] && scConfigured()) {
      viaSc = true;
      return '';
    }
    // discover.ts words a sign-in wall for a list; here it is one video.
    if (/signed-in/.test(err.message)) throw new Error(`${PLATFORM_LABEL[parsed.platform]} shows this video only to a signed-in account, and the app never signs in. Type its numbers in by hand.`);
    throw err;
  });
  if (viaSc) return readVideoSc(link);
  let raw: RawVideo;
  try {
    raw = JSON.parse(out.trim().split('\n').pop() ?? '');
  } catch {
    throw new Error('The video could not be read.');
  }
  const video = fromRaw(raw, parsed.platform);
  if (!video) throw new Error('The video could not be read.');
  return { video, channelName: str(raw.channel) || str(raw.uploader) || null, followers: num(raw.channel_follower_count) };
}

/**
 * A channel's latest videos (up to `max`), newest first, with whatever numbers
 * the site gives without a sign-in. Throws with a message for the person.
 */
export async function listChannel(c: { platform: Platform; url: string; handle?: string }, max = 40): Promise<Listing> {
  if (c.handle && !LISTABLE[c.platform]) {
    const ch = { platform: c.platform, handle: c.handle };
    // Our own connection first (exact views), then ScrapeCreators (views of any public
    // profile), then Business Discovery (Instagram, no views).
    const meta = sourceFor(ch) || !scConfigured() ? await listViaMeta(ch, max) : await listViaSc({ ...ch, url: c.url }, max);
    if (meta) {
      if (!meta.videos.length) throw new Error('No videos found on that channel yet.');
      return { ...meta, videos: newestFirst(meta.videos).slice(0, max) };
    }
  }
  const urls = listingUrls(c);
  const settled = await Promise.allSettled(
    // The /videos tab gives "3 days ago" only: approximate_date turns it into a date.
    urls.map((u) => listOne(u, max, c.platform === 'youtube' && u.endsWith('/videos') ? ['--extractor-args', 'youtubetab:approximate_date'] : [])),
  );
  const ok = settled.filter((s): s is PromiseFulfilledResult<{ top: RawVideo; entries: RawVideo[] }> => s.status === 'fulfilled').map((s) => s.value);
  if (!ok.length) {
    if (!LISTABLE[c.platform]) throw new Error(signInMessage(c.platform));
    const first = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
    throw first?.reason instanceof Error ? first.reason : new Error('The list could not be read.');
  }
  let videos = mergeById(ok.map((o) => o.entries.map((e) => fromRaw(e, c.platform)).filter((v): v is ScannedVideo => Boolean(v))));
  const top = ok[0].top;
  let name = str(top.channel) || str(ok[0].entries[0]?.channel) || str(top.uploader) || null;
  let followers = ok.map((o) => num(o.top.channel_follower_count)).find((n) => n != null) ?? null;

  // YouTube Shorts come without views or a date: read those one by one.
  const missing = videos.filter((v) => v.views == null).slice(0, max);
  if (missing.length) {
    const reads = await mapLimit(missing, PARALLEL, (v) => readVideo(v.url).catch(() => null));
    const byId = new Map(reads.filter((r): r is NonNullable<typeof r> => Boolean(r)).map((r) => [r.video.platformId, r]));
    videos = videos.map((v) => {
      const r = byId.get(v.platformId);
      // The list's link and title stay (the Shorts link, not /watch); the read fills the numbers.
      return r ? fillNulls(v, r.video) : v;
    });
    const reads2 = [...byId.values()];
    name ??= reads2.find((r) => r.channelName)?.channelName ?? null;
    // One read now and then reports a wrong, tiny follower count: the largest is the channel's.
    const counts = reads2.map((r) => r.followers).filter((n): n is number => n != null);
    if (followers == null && counts.length) followers = Math.max(...counts);
  }
  if (!videos.length) throw new Error('No videos found on that channel yet.');
  return { name, followers, videos: newestFirst(videos).slice(0, max) };
}
