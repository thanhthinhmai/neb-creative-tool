import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, channelVideos, channelVideoStats, runs } from '../db/schema';
import { cleanVideoUrl, PLATFORM_LABEL, videoIdFromUrl, type ChannelKind, type Platform } from './platform';
import { listChannel, readVideo, type ScannedVideo } from './scan';
import { planStat, rescore, type Numbers } from './score';

/**
 * Channels in the database (/channels, /api/channels): scans stored, numbers
 * kept one row per video per day, scores worked out again after each change.
 * Every read takes the brand, so nothing leaks across brands.
 */

/** An error with the HTTP status the API answers with; the message is for the person. */
export class ChannelError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const UUID = /^[0-9a-f-]{36}$/i;
type Raw = Record<string, unknown>;
const rowsOf = (res: unknown): Raw[] => (res as { rows?: Raw[] }).rows ?? (res as Raw[]);
const n = (v: unknown): number | null => (v == null ? null : Number(v));
const iso = (v: unknown): string | null => (v == null ? null : new Date(String(v)).toISOString());

export type ChannelRow = typeof channels.$inferSelect;
export type ChannelVideoRow = typeof channelVideos.$inferSelect;

export interface ChannelSummary {
  id: string;
  platform: Platform;
  kind: ChannelKind;
  url: string;
  handle: string;
  name: string | null;
  note: string | null;
  followers: number | null;
  medianViews: number | null;
  lastScanAt: string | null;
  lastScanError: string | null;
  createdBy: string | null;
  createdAt: string;
  videoCount: number;
  totalViews: number;
  outliers: number;
}

/** The brand's channels (of one kind, or all), each with its video count, total views and outliers. */
export async function listChannels(brandId: string, kind?: ChannelKind): Promise<ChannelSummary[]> {
  const raw = rowsOf(
    await db.execute(sql`
      select c.*,
        (select count(*)::int from channel_videos v where v.channel_id = c.id) as video_count,
        (select coalesce(sum(v.views), 0)::bigint from channel_videos v where v.channel_id = c.id) as total_views,
        (select count(*)::int from channel_videos v where v.channel_id = c.id and v.outlier) as outliers
      from channels c
      where c.brand_id = ${brandId} ${kind ? sql`and c.kind = ${kind}` : sql``}
      order by c.created_at asc`),
  );
  return raw.map((r) => ({
    id: String(r.id),
    platform: r.platform as Platform,
    kind: r.kind as ChannelKind,
    url: String(r.url),
    handle: String(r.handle),
    name: (r.name as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    followers: n(r.follower_count),
    medianViews: n(r.median_views),
    lastScanAt: iso(r.last_scan_at),
    lastScanError: (r.last_scan_error as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    createdAt: iso(r.created_at)!,
    videoCount: Number(r.video_count ?? 0),
    totalViews: Number(r.total_views ?? 0),
    outliers: Number(r.outliers ?? 0),
  }));
}

export async function getChannel(brandId: string, id: string): Promise<ChannelRow | null> {
  if (!UUID.test(id)) return null;
  const [c] = await db.select().from(channels).where(and(eq(channels.id, id), eq(channels.brandId, brandId)));
  return c ?? null;
}

/** A video of one of the brand's channels, with its channel. */
export async function getChannelVideo(brandId: string, id: string): Promise<{ video: ChannelVideoRow; channel: ChannelRow } | null> {
  if (!UUID.test(id)) return null;
  const [row] = await db
    .select({ video: channelVideos, channel: channels })
    .from(channelVideos)
    .innerJoin(channels, eq(channels.id, channelVideos.channelId))
    .where(and(eq(channelVideos.id, id), eq(channels.brandId, brandId)));
  return row ?? null;
}

/** Is this run (an app video) the brand's? */
export async function brandRun(brandId: string, runId: string): Promise<{ id: string; name: string } | null> {
  if (!UUID.test(runId)) return null;
  const [r] = await db
    .select({ id: runs.id, name: runs.name })
    .from(runs)
    .where(and(eq(runs.id, runId), eq(runs.brandId, brandId)));
  return r ?? null;
}

/** Write a video's numbers as of now: today's stats row is updated, another day's left as it was. */
export async function writeStat(videoId: string, nums: Partial<Numbers>, now = new Date()): Promise<void> {
  const [last] = await db
    .select({ id: channelVideoStats.id, at: channelVideoStats.at, views: channelVideoStats.views, likes: channelVideoStats.likes, comments: channelVideoStats.comments })
    .from(channelVideoStats)
    .where(eq(channelVideoStats.videoId, videoId))
    .orderBy(desc(channelVideoStats.at))
    .limit(1);
  const plan = planStat(last ?? null, nums, now);
  if (!plan) return;
  if (plan.action === 'update') await db.update(channelVideoStats).set(plan.values).where(eq(channelVideoStats.id, plan.id));
  else await db.insert(channelVideoStats).values({ videoId, ...plan.values });
}

/** Scores and outliers of a channel's videos again, against the median of its latest; the median kept on the channel. */
export async function rescoreChannel(channelId: string): Promise<{ medianViews: number | null; outliers: number }> {
  const rows = await db
    .select({ id: channelVideos.id, views: channelVideos.views, score: channelVideos.score, outlier: channelVideos.outlier, publishedAt: channelVideos.publishedAt, firstSeenAt: channelVideos.firstSeenAt })
    .from(channelVideos)
    .where(eq(channelVideos.channelId, channelId));
  const { medianViews, scores } = rescore(rows.map((r) => ({ id: r.id, views: r.views, at: r.publishedAt ?? r.firstSeenAt })));
  let outliers = 0;
  for (const r of rows) {
    const s = scores.get(r.id)!;
    if (s.outlier) outliers++;
    if (s.score !== r.score || s.outlier !== r.outlier) await db.update(channelVideos).set({ score: s.score, outlier: s.outlier }).where(eq(channelVideos.id, r.id));
  }
  await db.update(channels).set({ medianViews }).where(eq(channels.id, channelId));
  return { medianViews, outliers };
}

export type ScanResult = { ok: true; videos: number; added: number; outliers: number; medianViews: number | null } | { ok: false; error: string };

// One scan per channel at a time: a second ask waits for the one running.
const inflight = new Map<string, Promise<ScanResult>>();

/** Scan a channel now: its latest videos stored, numbers of today written, scores redone. Never throws. */
export function scanChannelNow(channelId: string): Promise<ScanResult> {
  const running = inflight.get(channelId);
  if (running) return running;
  const p = doScan(channelId)
    .catch((err): ScanResult => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
    .finally(() => inflight.delete(channelId));
  inflight.set(channelId, p);
  return p;
}

async function doScan(channelId: string): Promise<ScanResult> {
  const [c] = await db.select().from(channels).where(eq(channels.id, channelId));
  if (!c) return { ok: false, error: 'That channel is gone.' };
  const now = new Date();
  let listing;
  try {
    listing = await listChannel({ platform: c.platform as Platform, url: c.url });
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    // The time is kept on a failure too, so the daily schedule does not retry it every half hour.
    await db.update(channels).set({ lastScanAt: now, lastScanError: error }).where(eq(channels.id, c.id));
    return { ok: false, error };
  }
  const before = new Set(
    (await db.select({ p: channelVideos.platformId }).from(channelVideos).where(eq(channelVideos.channelId, c.id))).map((r) => r.p),
  );
  const saved = await db
    .insert(channelVideos)
    .values(listing.videos.map((v) => ({ channelId: c.id, ...v, source: 'scan' })))
    .onConflictDoUpdate({
      target: [channelVideos.channelId, channelVideos.platformId],
      // A video already here keeps its run link, its source and any number the site did not give this time.
      set: {
        url: sql.raw('excluded.url'),
        title: sql.raw(`case when excluded.title <> '' then excluded.title else channel_videos.title end`),
        durationS: sql.raw('coalesce(excluded.duration_s, channel_videos.duration_s)'),
        publishedAt: sql.raw('coalesce(channel_videos.published_at, excluded.published_at)'),
        thumbnailUrl: sql.raw('coalesce(excluded.thumbnail_url, channel_videos.thumbnail_url)'),
        views: sql.raw('coalesce(excluded.views, channel_videos.views)'),
        likes: sql.raw('coalesce(excluded.likes, channel_videos.likes)'),
        comments: sql.raw('coalesce(excluded.comments, channel_videos.comments)'),
        updatedAt: now,
      },
    })
    .returning({ id: channelVideos.id, platformId: channelVideos.platformId });
  const read = new Map(listing.videos.map((v) => [v.platformId, v]));
  for (const s of saved) {
    const v = read.get(s.platformId);
    if (v) await writeStat(s.id, v, now);
  }
  await db
    .update(channels)
    .set({
      lastScanAt: now,
      lastScanError: null,
      // A name the person gave stays; followers only when the site said.
      ...(c.name ? {} : { name: listing.name?.slice(0, 120) || null }),
      ...(listing.followers != null ? { followerCount: listing.followers } : {}),
    })
    .where(eq(channels.id, c.id));
  const { medianViews, outliers } = await rescoreChannel(c.id);
  return { ok: true, videos: saved.length, added: saved.filter((s) => !before.has(s.platformId)).length, outliers, medianViews };
}

export interface VideoInput {
  url: string;
  runId?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  publishedAt?: Date | null;
  title?: string;
}

/**
 * Add a video to a channel by its link (or, when the scan already has it, link
 * it and take the numbers given). The video is read first; when that fails the
 * numbers typed in are what is kept. Returns the row and what the read said.
 */
export async function addVideo(brandId: string, c: ChannelRow, input: VideoInput): Promise<{ video: ChannelVideoRow; existed: boolean; readError: string | null }> {
  const parsed = videoIdFromUrl(input.url);
  if (!parsed) throw new ChannelError(400, 'Paste the full link of the video (https://…).');
  if (parsed.platform !== c.platform) throw new ChannelError(400, `That link is not on ${PLATFORM_LABEL[c.platform as Platform]}, where this channel is.`);
  if (input.runId && !(await brandRun(brandId, input.runId))) throw new ChannelError(404, 'That app video is gone — reload the page.');
  const url = cleanVideoUrl(input.url);
  let read: ScannedVideo | null = null;
  let readError: string | null = null;
  try {
    read = (await readVideo(url)).video;
  } catch (err) {
    readError = err instanceof Error ? err.message : String(err);
  }
  const platformId = parsed.id ?? read?.platformId ?? url;
  const typed: Partial<Numbers> = { views: input.views ?? null, likes: input.likes ?? null, comments: input.comments ?? null };
  // What the site says now wins; a number it does not give is the one typed in.
  const nums: Numbers = { views: read?.views ?? typed.views ?? null, likes: read?.likes ?? typed.likes ?? null, comments: read?.comments ?? typed.comments ?? null };
  const now = new Date();
  const [had] = await db.select().from(channelVideos).where(and(eq(channelVideos.channelId, c.id), eq(channelVideos.platformId, platformId)));
  let video: ChannelVideoRow;
  if (had) {
    [video] = await db
      .update(channelVideos)
      .set({
        ...(input.runId !== undefined && input.runId !== null ? { runId: input.runId } : {}),
        ...(nums.views != null ? { views: nums.views } : {}),
        ...(nums.likes != null ? { likes: nums.likes } : {}),
        ...(nums.comments != null ? { comments: nums.comments } : {}),
        ...(had.publishedAt ? {} : { publishedAt: read?.publishedAt ?? input.publishedAt ?? null }),
        ...(had.title ? {} : { title: read?.title || input.title || '' }),
        updatedAt: now,
      })
      .where(eq(channelVideos.id, had.id))
      .returning();
  } else {
    [video] = await db
      .insert(channelVideos)
      .values({
        channelId: c.id,
        platformId,
        url: read?.url && /^https?:\/\//.test(read.url) ? read.url : url,
        title: (read?.title || input.title || '').slice(0, 300),
        durationS: read?.durationS ?? null,
        publishedAt: read?.publishedAt ?? input.publishedAt ?? null,
        thumbnailUrl: read?.thumbnailUrl ?? null,
        runId: input.runId ?? null,
        ...nums,
        source: 'manual',
      })
      .returning();
  }
  await writeStat(video.id, nums, now);
  await rescoreChannel(c.id);
  return { video, existed: Boolean(had), readError };
}

export interface VideoPatch {
  runId?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  publishedAt?: Date | null;
  title?: string;
}

/** Change a video by hand: its app video, its numbers (written as today's), its date or title. */
export async function updateVideo(brandId: string, v: ChannelVideoRow, patch: VideoPatch): Promise<ChannelVideoRow> {
  if (patch.runId && !(await brandRun(brandId, patch.runId))) throw new ChannelError(404, 'That app video is gone — reload the page.');
  const set: Partial<typeof channelVideos.$inferInsert> = { updatedAt: new Date() };
  if (patch.runId !== undefined) set.runId = patch.runId;
  if (patch.views !== undefined) set.views = patch.views;
  if (patch.likes !== undefined) set.likes = patch.likes;
  if (patch.comments !== undefined) set.comments = patch.comments;
  if (patch.publishedAt !== undefined) set.publishedAt = patch.publishedAt;
  if (patch.title !== undefined) set.title = patch.title.slice(0, 300);
  const [row] = await db.update(channelVideos).set(set).where(eq(channelVideos.id, v.id)).returning();
  const numbers = patch.views !== undefined || patch.likes !== undefined || patch.comments !== undefined;
  if (numbers) {
    await writeStat(v.id, { views: row.views, likes: row.likes, comments: row.comments });
    await rescoreChannel(v.channelId);
  } else if (patch.publishedAt !== undefined) await rescoreChannel(v.channelId);
  return row;
}

/** Read one video's numbers again from the site. On a failure nothing changes and the reason comes back. */
export async function refreshVideo(v: ChannelVideoRow): Promise<{ ok: true; video: ChannelVideoRow } | { ok: false; error: string }> {
  let read: ScannedVideo;
  try {
    read = (await readVideo(v.url)).video;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const now = new Date();
  const [row] = await db
    .update(channelVideos)
    .set({
      ...(read.title ? { title: read.title } : {}),
      ...(read.durationS != null ? { durationS: read.durationS } : {}),
      ...(read.thumbnailUrl ? { thumbnailUrl: read.thumbnailUrl } : {}),
      ...(v.publishedAt || !read.publishedAt ? {} : { publishedAt: read.publishedAt }),
      ...(read.views != null ? { views: read.views } : {}),
      ...(read.likes != null ? { likes: read.likes } : {}),
      ...(read.comments != null ? { comments: read.comments } : {}),
      updatedAt: now,
    })
    .where(eq(channelVideos.id, v.id))
    .returning();
  await writeStat(v.id, read, now);
  await rescoreChannel(v.channelId);
  return { ok: true, video: row };
}

export type VideoSort = 'recent' | 'views' | 'score';

export interface ChannelVideoItem {
  id: string;
  platformId: string;
  url: string;
  title: string;
  durationS: number | null;
  publishedAt: string | null;
  thumbnailUrl: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  score: number | null;
  outlier: boolean;
  source: 'scan' | 'manual';
  firstSeenAt: string;
  updatedAt: string;
  run: { id: string; name: string } | null;
  /** Numbers by day, oldest first (the last 90 days): the sparkline. */
  history: { at: string; views: number | null; likes: number | null; comments: number | null }[];
}

/** A channel's videos, sorted, each with its numbers by day and the app video it is. */
export async function listChannelVideos(channelId: string, sort: VideoSort = 'recent'): Promise<ChannelVideoItem[]> {
  const order =
    sort === 'views'
      ? sql`v.views desc nulls last, coalesce(v.published_at, v.first_seen_at) desc`
      : sort === 'score'
        ? sql`v.score desc nulls last, v.views desc nulls last`
        : sql`coalesce(v.published_at, v.first_seen_at) desc, v.first_seen_at desc`;
  const raw = rowsOf(
    await db.execute(sql`
      select v.*, r.name as run_name
      from channel_videos v left join runs r on r.id = v.run_id
      where v.channel_id = ${channelId}
      order by ${order}`),
  );
  const stats = rowsOf(
    await db.execute(sql`
      select s.video_id, s.at, s.views, s.likes, s.comments
      from channel_video_stats s join channel_videos v on v.id = s.video_id
      where v.channel_id = ${channelId} and s.at > now() - interval '90 days'
      order by s.at asc`),
  );
  const hist = new Map<string, ChannelVideoItem['history']>();
  for (const s of stats) {
    const k = String(s.video_id);
    if (!hist.has(k)) hist.set(k, []);
    hist.get(k)!.push({ at: iso(s.at)!, views: n(s.views), likes: n(s.likes), comments: n(s.comments) });
  }
  return raw.map((r) => ({
    id: String(r.id),
    platformId: String(r.platform_id),
    url: String(r.url),
    title: String(r.title ?? ''),
    durationS: n(r.duration_s),
    publishedAt: iso(r.published_at),
    thumbnailUrl: (r.thumbnail_url as string | null) ?? null,
    views: n(r.views),
    likes: n(r.likes),
    comments: n(r.comments),
    score: n(r.score),
    outlier: Boolean(r.outlier),
    source: (r.source === 'manual' ? 'manual' : 'scan') as 'scan' | 'manual',
    firstSeenAt: iso(r.first_seen_at)!,
    updatedAt: iso(r.updated_at)!,
    run: r.run_id ? { id: String(r.run_id), name: String(r.run_name ?? 'Video') } : null,
    history: hist.get(String(r.id)) ?? [],
  }));
}

/** Where an app video was published: its posts on the brand's channels. */
export async function videosForRun(brandId: string, runId: string) {
  if (!UUID.test(runId)) return [];
  const rows = await db
    .select({ video: channelVideos, channel: channels })
    .from(channelVideos)
    .innerJoin(channels, eq(channels.id, channelVideos.channelId))
    .where(and(eq(channelVideos.runId, runId), eq(channels.brandId, brandId)))
    .orderBy(desc(channelVideos.firstSeenAt));
  return rows.map(({ video: v, channel: c }) => ({
    id: v.id,
    url: v.url,
    title: v.title,
    publishedAt: v.publishedAt?.toISOString() ?? null,
    views: v.views,
    likes: v.likes,
    comments: v.comments,
    score: v.score,
    outlier: v.outlier,
    channel: { id: c.id, platform: c.platform as Platform, kind: c.kind as ChannelKind, handle: c.handle, name: c.name },
  }));
}

/** Where each of these app videos was published, for the library cards: run id → its posts, newest first. */
export async function publishedForRuns(brandId: string, runIds: string[]): Promise<Map<string, PublishedPost[]>> {
  const ids = runIds.filter((id) => UUID.test(id));
  const out = new Map<string, PublishedPost[]>();
  if (!ids.length) return out;
  const rows = await db
    .select({ runId: channelVideos.runId, url: channelVideos.url, views: channelVideos.views, channelId: channels.id, platform: channels.platform, handle: channels.handle, name: channels.name })
    .from(channelVideos)
    .innerJoin(channels, eq(channels.id, channelVideos.channelId))
    .where(and(inArray(channelVideos.runId, ids), eq(channels.brandId, brandId)))
    .orderBy(desc(channelVideos.firstSeenAt));
  for (const r of rows) {
    if (!r.runId) continue;
    const list = out.get(r.runId) ?? [];
    list.push({ url: r.url, views: r.views, channelId: r.channelId, platform: r.platform as Platform, channel: r.name || r.handle });
    out.set(r.runId, list);
  }
  return out;
}

/** One post of an app video on a channel, as the library card shows it. */
export interface PublishedPost {
  url: string;
  views: number | null;
  channelId: string;
  platform: Platform;
  /** The channel's name, else its handle. */
  channel: string;
}

/** The brand's channels with when each was last scanned: what the schedule picks from (lib/channels/schedule.ts). */
export async function scanCandidates(brandId: string): Promise<{ id: string; lastScanAt: Date | null }[]> {
  return db.select({ id: channels.id, lastScanAt: channels.lastScanAt }).from(channels).where(eq(channels.brandId, brandId));
}
