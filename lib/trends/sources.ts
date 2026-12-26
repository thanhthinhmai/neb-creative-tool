import { scRequest } from '../channels/scrapecreators';
import { ytdlp } from '../social/discover';
import { restMessage, youTubeRest } from '../social/youTubeRest';
import { isHashtag, type TrendPlatform } from './terms';

/**
 * Searching a Trends keyword through ScrapeCreators (one credit a request,
 * one request per platform per search; docs.scrapecreators.com):
 *   TikTok     /v1/tiktok/search/keyword (this month, by relevance) or
 *              /v1/tiktok/search/hashtag for a #term (no date filter: the list filters by date)
 *   Instagram  /v2/instagram/reels/search (reels Google has indexed, last month): no view
 *              count, so Instagram results are scored by likes
 *   YouTube    /v1/youtube/search (Shorts, this month) or /v1/youtube/search/hashtag (Shorts):
 *              a Short comes with its id and title only, so each is read with yt-dlp
 *              (free, a few at a time) for its views, date, channel and cover
 * TikTok is asked untrimmed: the trimmed answer has no sound. Its keyword search gives
 * each video bare or wrapped in aweme_info (the docs show the wrapper; a real answer of
 * 2026-12-18 had none): both are read.
 * The readers of each answer are pure, for scripts/check-trends.ts.
 */

export interface FoundVideo {
  platform: TrendPlatform;
  platformId: string;
  url: string;
  title: string;
  handle: string;
  authorUrl: string | null;
  authorFollowers: number | null;
  durationS: number | null;
  publishedAt: Date | null;
  thumbnailUrl: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  soundId: string | null;
  soundTitle: string | null;
}

const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : null);
const s = (x: unknown): string => (typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '');
// By characters, not UTF-16 units: an emoji is never cut in half.
const firstLine = (t: string) => Array.from(t.split('\n')[0].replace(/\s+/g, ' ').trim()).slice(0, 200).join('');
const date = (x: unknown): Date | null => {
  if (typeof x === 'number' && x > 0) return new Date(x * 1000);
  const d = s(x) ? new Date(s(x)) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

// ---------- TikTok ----------

export interface TtAweme {
  aweme_id?: string;
  desc?: string;
  create_time?: number;
  statistics?: {
    play_count?: number;
    digg_count?: number;
    comment_count?: number;
  };
  video?: {
    duration?: number;
    cover?: { url_list?: string[] };
    origin_cover?: { url_list?: string[] };
  };
  author?: { unique_id?: string; nickname?: string; follower_count?: number };
  music?: { id_str?: string; mid?: string; title?: string; author?: string };
}

/** One TikTok video of a search → a row; null without an id or author. Pure. */
export function ttItem(a: TtAweme): FoundVideo | null {
  const id = s(a.aweme_id);
  const user = s(a.author?.unique_id);
  if (!/^\d{6,}$/.test(id) || !user) return null;
  // The answer's own `url` can belong to another video: the link is built from the author and id.
  const ms = n(a.video?.duration);
  const musicId = s(a.music?.id_str) || s(a.music?.mid);
  return {
    platform: 'tiktok',
    platformId: id,
    url: `https://www.tiktok.com/@${user}/video/${id}`,
    title: firstLine(s(a.desc)) || 'TikTok video',
    handle: `@${user}`,
    authorUrl: `https://www.tiktok.com/@${user}`,
    // 0 is what the hashtag search says when it does not know.
    authorFollowers: n(a.author?.follower_count) || null,
    durationS: ms != null ? Math.round(ms / 100) / 10 : null,
    publishedAt: date(a.create_time),
    thumbnailUrl: s(a.video?.cover?.url_list?.[0]) || s(a.video?.origin_cover?.url_list?.[0]) || null,
    views: n(a.statistics?.play_count),
    likes: n(a.statistics?.digg_count),
    comments: n(a.statistics?.comment_count),
    soundId: musicId ? `tiktok:${musicId}` : null,
    soundTitle: s(a.music?.title) ? `${s(a.music?.title)}${s(a.music?.author) ? ` – ${s(a.music?.author)}` : ''}`.slice(0, 200) : null,
  };
}

async function searchTikTok(term: string): Promise<FoundVideo[]> {
  const list: TtAweme[] = isHashtag(term)
    ? ((await scRequest<{ aweme_list?: TtAweme[] }>('/v1/tiktok/search/hashtag', { hashtag: term.slice(1) })).aweme_list ?? [])
    : (
        (
          await scRequest<{ search_item_list?: (TtAweme & { aweme_info?: TtAweme })[] }>('/v1/tiktok/search/keyword', {
            query: term,
            date_posted: 'this-month',
            sort_by: 'relevance',
          })
        ).search_item_list ?? []
      ).map((x) => x.aweme_info ?? x);
  return list.map(ttItem).filter((v): v is FoundVideo => Boolean(v));
}

// ---------- Instagram ----------

export interface IgReel {
  shortcode?: string;
  url?: string;
  caption?: string;
  taken_at?: string | number;
  like_count?: number;
  comment_count?: number;
  video_duration?: number;
  thumbnail_src?: string;
  display_url?: string;
  is_video?: boolean;
  owner?: { username?: string; follower_count?: number };
  clips_music_attribution_info?: {
    artist_name?: string;
    song_name?: string;
    audio_id?: string;
    uses_original_audio?: boolean;
  };
}

/** One reel of a search → a row (no views: Instagram's search does not give them). Pure. */
export function igReel(r: IgReel): FoundVideo | null {
  const code = s(r.shortcode);
  if (!/^[\w-]{5,}$/.test(code) || r.is_video === false) return null;
  const user = s(r.owner?.username);
  const m = r.clips_music_attribution_info;
  const audio = s(m?.audio_id);
  return {
    platform: 'instagram',
    platformId: code,
    url: `https://www.instagram.com/reel/${code}/`,
    title: firstLine(s(r.caption)) || 'Instagram reel',
    handle: user ? `@${user}` : '',
    authorUrl: user ? `https://www.instagram.com/${user}` : null,
    authorFollowers: n(r.owner?.follower_count),
    durationS: typeof r.video_duration === 'number' && Number.isFinite(r.video_duration) ? r.video_duration : null,
    publishedAt: date(r.taken_at),
    thumbnailUrl: s(r.thumbnail_src) || s(r.display_url) || null,
    views: null,
    likes: n(r.like_count),
    comments: n(r.comment_count),
    soundId: audio && !m?.uses_original_audio ? `instagram:${audio}` : null,
    soundTitle: audio && !m?.uses_original_audio && s(m?.song_name) ? `${s(m?.song_name)}${s(m?.artist_name) ? ` – ${s(m?.artist_name)}` : ''}`.slice(0, 200) : null,
  };
}

async function searchInstagram(term: string): Promise<FoundVideo[]> {
  const j = await scRequest<{ reels?: IgReel[] }>('/v2/instagram/reels/search', { query: term, date_posted: 'last-month' });
  return (j.reels ?? []).map(igReel).filter((v): v is FoundVideo => Boolean(v));
}

// ---------- YouTube ----------

export interface YtItem {
  /** "video" | "short" (a Short comes with a /watch link). */
  type?: string;
  id?: string;
  url?: string;
  title?: string;
  thumbnail?: string;
  channel?: { id?: string; title?: string; handle?: string };
  viewCountInt?: number;
  publishedTime?: string;
  lengthSeconds?: number;
}

/** One YouTube Short or video of a search → a row. Pure. */
export function ytItem(v: YtItem): FoundVideo | null {
  const id = s(v.id);
  if (!/^[\w-]{11}$/.test(id)) return null;
  const handle = s(v.channel?.handle);
  const chId = s(v.channel?.id);
  const short = v.type === 'short' || /\/shorts\//.test(s(v.url));
  return {
    platform: 'youtube',
    platformId: id,
    url: short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
    title: firstLine(s(v.title)) || 'YouTube video',
    handle: handle ? (handle.startsWith('@') ? handle : `@${handle}`) : s(v.channel?.title),
    authorUrl: handle ? `https://www.youtube.com/${handle.startsWith('@') ? handle : `@${handle}`}` : chId ? `https://www.youtube.com/channel/${chId}` : null,
    authorFollowers: null,
    durationS: n(v.lengthSeconds),
    // Worked out by the service from "3 days ago": close enough for a week's window.
    publishedAt: date(v.publishedTime),
    thumbnailUrl: s(v.thumbnail) || null,
    views: n(v.viewCountInt),
    likes: null,
    comments: null,
    soundId: null,
    soundTitle: null,
  };
}

/** What yt-dlp says of one YouTube video, for the fields a search left empty. */
export interface YtRead {
  view_count?: number;
  timestamp?: number;
  upload_date?: string;
  duration?: number;
  thumbnail?: string;
  channel?: string;
  uploader_id?: string;
  channel_url?: string;
  channel_follower_count?: number;
}

/** A Short of a search with what yt-dlp read filled in (the search's own values kept). Pure. */
export function fillYt(v: FoundVideo, r: YtRead): FoundVideo {
  const d = s(r.upload_date);
  const handle = s(r.uploader_id).startsWith('@') ? s(r.uploader_id) : '';
  return {
    ...v,
    views: v.views ?? n(r.view_count),
    publishedAt: v.publishedAt ?? (n(r.timestamp) ? new Date(n(r.timestamp)! * 1000) : /^\d{8}$/.test(d) ? new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8))) : null),
    durationS: v.durationS ?? n(r.duration),
    thumbnailUrl: v.thumbnailUrl ?? (s(r.thumbnail) || null),
    handle: v.handle || handle || s(r.channel),
    authorUrl: v.authorUrl ?? (handle ? `https://www.youtube.com/${handle}` : s(r.channel_url) || null),
    authorFollowers: v.authorFollowers ?? n(r.channel_follower_count),
  };
}

const YT_FIELDS = '%(.{view_count,timestamp,upload_date,duration,thumbnail,channel,uploader_id,channel_url,channel_follower_count})j';
const YT_PARALLEL = 4;

/** Read the Shorts that came without views, a few at a time; one that cannot be read stays as it was. */
async function fillYouTube(list: FoundVideo[]): Promise<FoundVideo[]> {
  const out = [...list];
  let next = 0;
  await Promise.all(
    Array.from({ length: YT_PARALLEL }, async () => {
      while (next < out.length) {
        const i = next++;
        if (out[i].views != null) continue;
        try {
          const raw = await ytdlp(['--skip-download', '--no-playlist', '--ignore-no-formats-error', '--print', YT_FIELDS, out[i].url], 60_000);
          out[i] = fillYt(out[i], JSON.parse(raw.trim().split('\n').pop() ?? '{}'));
        } catch {
          /* kept without numbers: it is not scored */
        }
      }
    }),
  );
  return out;
}

async function searchYouTube(term: string): Promise<FoundVideo[]> {
  // Its Shorts come without views, read from YouTube itself: no credit is spent while it refuses us.
  const until = youTubeRest();
  if (until) throw new Error(restMessage(until));
  let found: FoundVideo[];
  if (isHashtag(term)) {
    const j = await scRequest<{ videos?: YtItem[] }>('/v1/youtube/search/hashtag', { hashtag: term.slice(1), type: 'shorts' });
    found = (j.videos ?? []).map(ytItem).filter((v): v is FoundVideo => Boolean(v));
  } else {
    const j = await scRequest<{ shorts?: YtItem[]; videos?: YtItem[] }>('/v1/youtube/search', { query: term, type: 'shorts', uploadDate: 'this_month' });
    found = [...(j.shorts ?? []), ...(j.videos ?? [])].map(ytItem).filter((v): v is FoundVideo => Boolean(v));
  }
  return fillYouTube(found);
}

/** One page of a term's results on one platform (one credit). Throws with a message for the person. */
export function searchOn(platform: TrendPlatform, term: string): Promise<FoundVideo[]> {
  return platform === 'tiktok' ? searchTikTok(term) : platform === 'instagram' ? searchInstagram(term) : searchYouTube(term);
}
