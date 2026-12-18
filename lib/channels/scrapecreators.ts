import path from 'node:path';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';
import { videoIdFromUrl } from './platform';
import type { Listing, ScannedVideo } from './scan';

/**
 * ScrapeCreators (scrapecreators.com): a paid service that reads public
 * Instagram and Facebook profiles, for the channels Meta's API does not give
 * us (someone else's account, a competitor). Its API key is typed by the owner
 * in Settings › ScrapeCreators and kept sealed (scrapecreators-settings.json,
 * SECRET_FILE in lib/accounts/vault.ts); it never goes back to a page.
 *
 * Each request costs one credit (an empty answer too; errors and cache hits
 * none), so a channel's scan asks for little:
 *   Instagram  the profile (name, followers) + up to 3 pages of posts, videos only:
 *              views (public count: Facebook views of a cross-post not included), likes, comments
 *   Facebook   up to 3 pages of the page's reels (views: the rounded badge count) +
 *              one page of posts for likes and comments of the latest videos
 * A video added by link is read with one request when yt-dlp cannot read it.
 * Trends keywords are searched with the same key (lib/trends/sources.ts).
 */

const BASE = 'https://api.scrapecreators.com';
const TIMEOUT_MS = 30_000;
const PAGES = 3;

export interface ScSettings {
  apiKey: string;
  savedAt: number;
  /** The last check: the credits left when the key worked, else the reason. */
  check: { at: number; ok: boolean; credits?: number; error?: string } | null;
  /** Credits left, as the last answer said. */
  credits: number | null;
  creditsAt: number | null;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'scrapecreators-settings.json');

export function readSc(): ScSettings | null {
  const s = readJson<Partial<ScSettings>>(file(), () => ({}));
  if (!s.apiKey) return null;
  return { apiKey: s.apiKey, savedAt: s.savedAt ?? 0, check: s.check ?? null, credits: s.credits ?? null, creditsAt: s.creditsAt ?? null };
}

export const scConfigured = () => Boolean(readSc());

function write(s: ScSettings | null) {
  writeJson(file(), s ?? {}, 0o600);
}

/** For the page: the key's last 4 characters, the last check, the credits left. */
export function publicSc() {
  const s = readSc();
  return { key: s ? { key: `•••${s.apiKey.slice(-4)}`, savedAt: s.savedAt, check: s.check, credits: s.credits, creditsAt: s.creditsAt } : null };
}

/** Why ScrapeCreators said no, for the person. */
function why(status: number, body: { message?: unknown }): string {
  if (status === 401) return 'ScrapeCreators refused the API key: check it in Settings › ScrapeCreators.';
  if (status === 402) return 'ScrapeCreators is out of credits: buy more on scrapecreators.com.';
  if (status === 404) return typeof body.message === 'string' && body.message ? `ScrapeCreators: ${body.message}` : 'ScrapeCreators found no such profile (private, or the link is wrong).';
  if (status === 403) return 'ScrapeCreators could not open this profile (age-restricted or blocked).';
  const m = typeof body.message === 'string' ? body.message : '';
  return `ScrapeCreators answered ${status}${m ? `: ${m}` : ''}.`;
}

function noteCredits(left: unknown) {
  if (typeof left !== 'number' || !Number.isFinite(left)) return;
  const s = readSc();
  if (s) write({ ...s, credits: left, creditsAt: Date.now() });
}

/** One request with the saved key (or `key`). Throws with a message for the person. */
async function sc<T>(route: string, params: Record<string, string>, key?: string): Promise<T> {
  const apiKey = key ?? readSc()?.apiKey;
  if (!apiKey) throw new Error('No ScrapeCreators API key saved (Settings › ScrapeCreators).');
  let r: Response;
  try {
    r = await fetch(`${BASE}${route}?${new URLSearchParams(params)}`, { headers: { 'x-api-key': apiKey }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const timeout = err instanceof Error && /timeout|abort/i.test(err.name + err.message);
    throw new Error(timeout ? 'ScrapeCreators did not answer in 30 s.' : `Could not reach ScrapeCreators (${err instanceof Error ? err.message : String(err)}).`);
  }
  const j = (await r.json().catch(() => ({}))) as T & { message?: unknown; credits_remaining?: unknown; success?: unknown };
  if (!r.ok || j.success === false) throw new Error(why(r.status, j));
  if (!key) noteCredits(j.credits_remaining);
  return j;
}

/** One request with the saved key, for other readers (lib/trends/sources.ts). */
export const scRequest = <T>(route: string, params: Record<string, string>) => sc<T>(route, params);

async function checkKey(apiKey: string): Promise<NonNullable<ScSettings['check']>> {
  const at = Date.now();
  try {
    // Free: costs no credit.
    const j = await sc<{ creditCount?: number }>('/v1/account/credit-balance', {}, apiKey);
    return { at, ok: true, credits: typeof j.creditCount === 'number' ? j.creditCount : undefined };
  } catch (err) {
    return { at, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Save the key and check it at once (free). */
export async function saveSc(input: { apiKey?: string }) {
  const apiKey = (input.apiKey ?? '').trim();
  if (!/^[\w-]{10,200}$/.test(apiKey)) throw new Error('Paste the API key from scrapecreators.com › Dashboard (letters and digits, no spaces).');
  const check = await checkKey(apiKey);
  write({ apiKey, savedAt: Date.now(), check, credits: check.credits ?? null, creditsAt: check.ok ? check.at : null });
  return publicSc();
}

export async function recheckSc() {
  const s = readSc();
  if (!s) throw new Error('No ScrapeCreators API key saved yet.');
  const check = await checkKey(s.apiKey);
  write({ ...s, check, ...(check.ok ? { credits: check.credits ?? s.credits, creditsAt: check.at } : {}) });
  return publicSc();
}

export function clearSc() {
  write(null);
  return publicSc();
}

// ---------- reading ----------

const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : null);
const s = (x: unknown): string => (typeof x === 'string' ? x : '');
// By characters, not UTF-16 units: an emoji is never cut in half.
const firstLine = (t: string) => Array.from(t.split('\n')[0].replace(/\s+/g, ' ').trim()).slice(0, 200).join('');
const unix = (x: unknown): Date | null => (n(x) ? new Date(n(x)! * 1000) : null);
const isoDate = (x: unknown): Date | null => {
  if (typeof x === 'number') return unix(x);
  const d = s(x) ? new Date(s(x)) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/** An Instagram post item (user/posts, or user/reels' item.media). */
export interface IgItem {
  code?: string;
  media_type?: number;
  product_type?: string;
  video_versions?: unknown[];
  play_count?: number;
  ig_play_count?: number;
  like_count?: number;
  comment_count?: number;
  taken_at?: number;
  caption?: { text?: string } | null;
  video_duration?: number;
  image_versions2?: { candidates?: { url?: string }[] };
  display_uri?: string;
}

const igIsVideo = (m: IgItem) => m.media_type === 2 || m.product_type === 'clips' || m.product_type === 'igtv' || (Array.isArray(m.video_versions) && m.video_versions.length > 0);

/** One Instagram item → a video row; null for photos and carousels. Pure. */
export function igItem(m: IgItem): ScannedVideo | null {
  if (!igIsVideo(m) || !s(m.code)) return null;
  const url = `https://www.instagram.com/${m.product_type === 'clips' ? 'reel' : 'p'}/${m.code}/`;
  const id = videoIdFromUrl(url)?.id;
  if (!id) return null;
  return {
    platformId: id,
    url,
    title: firstLine(s(m.caption?.text)) || 'Instagram video',
    durationS: typeof m.video_duration === 'number' && Number.isFinite(m.video_duration) ? m.video_duration : null,
    publishedAt: unix(m.taken_at),
    thumbnailUrl: s(m.image_versions2?.candidates?.[0]?.url) || s(m.display_uri) || null,
    views: n(m.play_count) ?? n(m.ig_play_count),
    likes: n(m.like_count),
    comments: n(m.comment_count),
  };
}

export async function listInstagramSc(handle: string, max = 40): Promise<Listing> {
  const h = handle.replace(/^@/, '');
  const prof = await sc<{ data?: { user?: { full_name?: string; username?: string; edge_followed_by?: { count?: number } } } }>('/v1/instagram/profile', { handle: h });
  const u = prof.data?.user;
  const videos: ScannedVideo[] = [];
  let cursor = '';
  for (let page = 0; page < PAGES && videos.length < max; page++) {
    const j = await sc<{ items?: IgItem[]; next_max_id?: string; more_available?: boolean }>('/v2/instagram/user/posts', cursor ? { handle: h, next_max_id: cursor } : { handle: h });
    for (const m of j.items ?? []) {
      const v = igItem(m);
      if (v && !videos.some((x) => x.platformId === v.platformId)) videos.push(v);
    }
    cursor = s(j.next_max_id);
    if (!j.more_available || !cursor) break;
  }
  return { name: s(u?.full_name) || s(u?.username) || null, followers: n(u?.edge_followed_by?.count), videos: videos.slice(0, max) };
}

export interface FbReel {
  id?: string;
  video_id?: string;
  url?: string;
  view_count?: number;
  creation_time?: string;
  thumbnail?: string;
  description?: string;
  play_time_in_ms?: number;
  author?: { name?: string };
}
export interface FbPost {
  id?: string;
  url?: string;
  permalink?: string;
  text?: string;
  videoViewCount?: number | null;
  reactionCount?: number;
  commentCount?: number;
  publishTime?: number;
  videoDetails?: { thumbnailUrl?: string } | null;
  author?: { name?: string };
}

/** The video id of a Facebook link, else a numeric fallback id. */
function fbId(url: string, fallback?: string): string | null {
  const id = url ? videoIdFromUrl(url)?.id : null;
  if (id) return id;
  return fallback && /^\d{6,}$/.test(fallback) ? fallback : null;
}

/** One Facebook reel → a video row. Pure. */
export function fbReel(r: FbReel): ScannedVideo | null {
  const url = s(r.url);
  const id = fbId(url, s(r.video_id));
  if (!url || !id) return null;
  return {
    platformId: id,
    url,
    title: firstLine(s(r.description)) || 'Facebook reel',
    durationS: n(r.play_time_in_ms) != null ? Math.round(n(r.play_time_in_ms)! / 100) / 10 : null,
    publishedAt: isoDate(r.creation_time),
    thumbnailUrl: s(r.thumbnail) || null,
    views: n(r.view_count),
    likes: null,
    comments: null,
  };
}

/** One Facebook post that is a video → a video row; null for other posts. Pure. */
export function fbPost(p: FbPost): ScannedVideo | null {
  const url = s(p.url) || s(p.permalink);
  if (!p.videoDetails && !/\/(reel|videos)\//.test(url)) return null;
  const id = fbId(url);
  if (!url || !id) return null;
  return {
    platformId: id,
    url,
    title: firstLine(s(p.text)) || 'Facebook video',
    durationS: null,
    publishedAt: unix(p.publishTime),
    thumbnailUrl: s(p.videoDetails?.thumbnailUrl) || null,
    views: n(p.videoViewCount),
    likes: n(p.reactionCount),
    comments: n(p.commentCount),
  };
}

export async function listFacebookSc(pageUrl: string, max = 40): Promise<Listing> {
  const videos: ScannedVideo[] = [];
  let name: string | null = null;
  let cursor = '';
  let nextPage = '';
  for (let page = 0; page < PAGES && videos.length < max; page++) {
    const q: Record<string, string> = { url: pageUrl };
    if (cursor) q.cursor = cursor;
    if (nextPage) q.next_page_id = nextPage;
    const j = await sc<{ reels?: FbReel[]; cursor?: string; next_page_id?: string }>('/v1/facebook/profile/reels', q);
    for (const r of j.reels ?? []) {
      name ??= s(r.author?.name) || null;
      const v = fbReel(r);
      if (v && !videos.some((x) => x.platformId === v.platformId)) videos.push(v);
    }
    cursor = s(j.cursor);
    nextPage = s(j.next_page_id);
    if (!cursor && !nextPage) break;
  }
  // Likes and comments are on the posts list only (a few a page): fill what it has.
  const posts = await sc<{ posts?: FbPost[] }>('/v1/facebook/profile/posts', { url: pageUrl }).catch(() => ({ posts: [] as FbPost[] }));
  for (const p of posts.posts ?? []) {
    name ??= s(p.author?.name) || null;
    const v = fbPost(p);
    if (!v) continue;
    const have = videos.find((x) => x.platformId === v.platformId);
    if (have) {
      have.likes ??= v.likes;
      have.comments ??= v.comments;
      // The badge count is rounded: the post's own count, when given, is the exact one.
      if (v.views != null) have.views = v.views;
    } else videos.push(v);
  }
  return { name, followers: null, videos: videos.slice(0, max) };
}

/** A channel's latest videos through ScrapeCreators. */
export function listViaSc(c: { platform: string; url: string; handle: string }, max = 40): Promise<Listing> {
  return c.platform === 'instagram' ? listInstagramSc(c.handle, max) : listFacebookSc(c.url, max);
}

/** One Instagram or Facebook video by its link (one credit). */
export async function readVideoSc(link: string): Promise<{ video: ScannedVideo; channelName: string | null; followers: number | null }> {
  const p = videoIdFromUrl(link);
  if (p?.platform === 'instagram') {
    const j = await sc<{
      data?: {
        xdt_shortcode_media?: {
          shortcode?: string;
          is_video?: boolean;
          product_type?: string;
          video_play_count?: number;
          video_duration?: number;
          edge_media_preview_like?: { count?: number };
          edge_media_to_parent_comment?: { count?: number };
          edge_media_to_caption?: { edges?: { node?: { text?: string } }[] };
          taken_at_timestamp?: number;
          display_url?: string;
          owner?: { username?: string; full_name?: string; edge_followed_by?: { count?: number } };
        };
      };
    }>('/v1/instagram/post', { url: link });
    const m = j.data?.xdt_shortcode_media;
    const id = s(m?.shortcode) || p.id;
    if (!m || !id) throw new Error('ScrapeCreators could not read this video.');
    return {
      video: {
        platformId: id,
        url: `https://www.instagram.com/${m.product_type === 'clips' ? 'reel' : 'p'}/${id}/`,
        title: firstLine(s(m.edge_media_to_caption?.edges?.[0]?.node?.text)) || 'Instagram video',
        durationS: typeof m.video_duration === 'number' ? m.video_duration : null,
        publishedAt: unix(m.taken_at_timestamp),
        thumbnailUrl: s(m.display_url) || null,
        views: n(m.video_play_count),
        likes: n(m.edge_media_preview_like?.count),
        comments: n(m.edge_media_to_parent_comment?.count),
      },
      channelName: s(m.owner?.full_name) || s(m.owner?.username) || null,
      followers: n(m.owner?.edge_followed_by?.count),
    };
  }
  if (p?.platform === 'facebook') {
    const j = await sc<{
      post_id?: string;
      url?: string;
      description?: string;
      creation_time?: string;
      view_count?: number;
      like_count?: number;
      comment_count?: number;
      thumbnail?: string;
      video?: { length_in_second?: number; thumbnail?: string };
      author?: { name?: string };
    }>('/v1/facebook/post', { url: link });
    const url = s(j.url) || link;
    const id = fbId(url, s(j.post_id)) ?? p.id;
    if (!id) throw new Error('ScrapeCreators could not read this video.');
    return {
      video: {
        platformId: id,
        url,
        title: firstLine(s(j.description)) || 'Facebook video',
        durationS: n(j.video?.length_in_second),
        publishedAt: isoDate(j.creation_time),
        thumbnailUrl: s(j.thumbnail) || s(j.video?.thumbnail) || null,
        views: n(j.view_count),
        likes: n(j.like_count),
        comments: n(j.comment_count),
      },
      channelName: s(j.author?.name) || null,
      followers: null,
    };
  }
  throw new Error('ScrapeCreators reads Instagram and Facebook links only.');
}
