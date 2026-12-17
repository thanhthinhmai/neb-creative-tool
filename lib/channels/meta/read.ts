import { videoIdFromUrl } from '../platform';
import type { Listing, ScannedVideo } from '../scan';
import { anyInstagram, markBroken, sourceFor } from './connect';
import { GRAPH } from './settings';

/**
 * Our Instagram and Facebook channels read through Meta's API once connected
 * (lib/channels/meta/connect.ts), instead of yt-dlp, which cannot list them:
 *   Instagram  the latest 40 posts that are videos (reels): views, likes, comments, date, cover
 *   Facebook   the Page's latest videos and reels: views, likes, comments, length, date, cover
 *   Instagram competitors (a business or creator account): likes and comments
 *              through Business Discovery, by any connected Instagram account; no views.
 * Returns null when no connection covers the channel, so the scan goes on as before.
 */

const TIMEOUT_MS = 20_000;
const PARALLEL = 4;

class MetaError extends Error {
  code?: number;
}

async function graph<T>(pathAndQuery: string, token: string): Promise<T> {
  const r = await fetch(`${GRAPH}/${pathAndQuery}${pathAndQuery.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!r.ok || j.error) {
    const e = new MetaError(j.error?.message ?? `Meta answered ${r.status}`);
    e.code = j.error?.code;
    throw e;
  }
  return j;
}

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

const firstLine = (s: string | undefined) => (s ?? '').split('\n')[0].trim().slice(0, 200);
/** A metric's number from an insights answer (values[0].value or total_value.value). */
function metric(j: { data?: { values?: { value?: unknown }[]; total_value?: { value?: unknown } }[] }): number | null {
  const d = j.data?.[0];
  const v = d?.total_value?.value ?? d?.values?.[0]?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

interface IgMedia {
  id: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  timestamp?: string;
  thumbnail_url?: string;
  like_count?: number;
  comments_count?: number;
}

const isVideo = (m: IgMedia) => m.media_type === 'VIDEO' || m.media_product_type === 'REELS';

function igVideo(m: IgMedia, views: number | null): ScannedVideo | null {
  const url = m.permalink ?? '';
  const id = videoIdFromUrl(url)?.id;
  if (!id) return null;
  return {
    platformId: id,
    url,
    title: firstLine(m.caption) || 'Instagram video',
    durationS: null,
    publishedAt: m.timestamp ? new Date(m.timestamp) : null,
    thumbnailUrl: m.thumbnail_url ?? null,
    views,
    likes: m.like_count ?? null,
    comments: m.comments_count ?? null,
  };
}

async function listInstagram(igId: string, token: string, max: number): Promise<Listing> {
  const me = await graph<{ username?: string; name?: string; followers_count?: number }>(`${igId}?fields=username,name,followers_count`, token);
  const media = await graph<{ data: IgMedia[] }>(
    `${igId}/media?limit=${Math.min(100, max * 2)}&fields=id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,like_count,comments_count`,
    token,
  );
  const vids = media.data.filter(isVideo).slice(0, max);
  const views = await mapLimit(vids, PARALLEL, (m) =>
    graph<Parameters<typeof metric>[0]>(`${m.id}/insights?metric=views`, token)
      .then(metric)
      .catch(() => null),
  );
  return {
    name: me.name || me.username || null,
    followers: me.followers_count ?? null,
    videos: vids.map((m, i) => igVideo(m, views[i])).filter((v): v is ScannedVideo => Boolean(v)),
  };
}

async function listInstagramCompetitor(handle: string, viaIg: string, token: string, max: number): Promise<Listing> {
  const u = handle.replace(/^@/, '');
  const j = await graph<{ business_discovery?: { name?: string; username?: string; followers_count?: number; media?: { data: IgMedia[] } } }>(
    `${viaIg}?fields=business_discovery.username(${encodeURIComponent(u)}){name,username,followers_count,media.limit(${Math.min(100, max * 2)}){id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count}}`,
    token,
  );
  const bd = j.business_discovery;
  if (!bd) throw new Error('Instagram gives a profile’s videos only for business or creator accounts.');
  return {
    name: bd.name || bd.username || null,
    followers: bd.followers_count ?? null,
    videos: (bd.media?.data ?? []).filter(isVideo).slice(0, max).map((m) => igVideo(m, null)).filter((v): v is ScannedVideo => Boolean(v)),
  };
}

interface FbVideo {
  id: string;
  title?: string;
  description?: string;
  permalink_url?: string;
  created_time?: string;
  length?: number;
  picture?: string;
  likes?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
}

const FB_FIELDS = 'id,title,description,permalink_url,created_time,length,picture,likes.summary(true).limit(0),comments.summary(true).limit(0)';

async function listFacebook(pageId: string, token: string, max: number): Promise<Listing> {
  const page = await graph<{ name?: string; followers_count?: number; fan_count?: number }>(`${pageId}?fields=name,followers_count,fan_count`, token);
  const [videos, reels] = await Promise.all([
    graph<{ data: FbVideo[] }>(`${pageId}/videos?limit=${max}&fields=${FB_FIELDS}`, token).catch(() => ({ data: [] as FbVideo[] })),
    graph<{ data: FbVideo[] }>(`${pageId}/video_reels?limit=${max}&fields=${FB_FIELDS}`, token).catch(() => ({ data: [] as FbVideo[] })),
  ]);
  const byId = new Map<string, FbVideo>();
  for (const v of [...videos.data, ...reels.data]) if (!byId.has(v.id)) byId.set(v.id, v);
  const list = [...byId.values()].sort((a, b) => (b.created_time ?? '').localeCompare(a.created_time ?? '')).slice(0, max);
  const views = await mapLimit(list, PARALLEL, async (v) => {
    for (const m of ['total_video_views', 'blue_reels_play_count']) {
      const n = await graph<Parameters<typeof metric>[0]>(`${v.id}/video_insights?metric=${m}`, token)
        .then(metric)
        .catch(() => null);
      if (n != null) return n;
    }
    return null;
  });
  return {
    name: page.name ?? null,
    followers: page.followers_count ?? page.fan_count ?? null,
    videos: list.map((v, i) => {
      const link = v.permalink_url ? (v.permalink_url.startsWith('http') ? v.permalink_url : `https://www.facebook.com${v.permalink_url}`) : `https://www.facebook.com/watch/?v=${v.id}`;
      return {
        platformId: v.id,
        url: link,
        title: firstLine(v.title || v.description) || 'Facebook video',
        durationS: typeof v.length === 'number' ? Math.round(v.length) : null,
        publishedAt: v.created_time ? new Date(v.created_time) : null,
        thumbnailUrl: v.picture ?? null,
        views: views[i],
        likes: v.likes?.summary?.total_count ?? null,
        comments: v.comments?.summary?.total_count ?? null,
      };
    }),
  };
}

/** Meta's "token refused" (190) or "permission removed" (10, 200): the person connects again. */
function brokenToken(err: unknown): boolean {
  const c = (err as MetaError)?.code;
  return c === 190 || c === 10 || c === 200;
}

/**
 * The channel's latest videos through Meta, or null when no connection covers it.
 * Throws with a message for the person when Meta refuses.
 */
export async function listViaMeta(c: { platform: string; handle: string; kind?: string }, max = 40): Promise<Listing | null> {
  if (c.platform !== 'instagram' && c.platform !== 'facebook') return null;
  const src = sourceFor(c);
  if (!src) {
    // Covered by a connection Meta refused: say so, not "signed-in only".
    const was = sourceFor(c, { broken: true });
    if (was?.broken) throw new Error(`Meta refused the connection (${was.broken}). Connect again in Settings › Meta app.`);
  }
  try {
    if (src?.kind === 'instagram') return await listInstagram(src.ig.id, src.page.token, max);
    if (src?.kind === 'facebook') return await listFacebook(src.page.id, src.page.token, max);
    if (c.platform === 'instagram') {
      const via = anyInstagram();
      if (via) return await listInstagramCompetitor(c.handle, via.ig.id, via.page.token, max);
    }
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (brokenToken(err)) {
      const id = src?.kind === 'instagram' ? src.ig.id : src?.kind === 'facebook' ? src.page.id : anyInstagram()?.ig.id;
      if (id) markBroken(id, msg);
      throw new Error(`Meta refused the connection (${msg}). Connect again in Settings › Meta app.`);
    }
    throw new Error(`Meta: ${msg}`);
  }
}
