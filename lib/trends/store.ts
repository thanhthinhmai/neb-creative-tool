import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, channelVideos, scheduleProposals, schedules, socialProjects, trendHides, trendLooks, trendTerms, trendVideos } from '../db/schema';
import { cleanVideoUrl } from '../channels/platform';
import { searchOn, type FoundVideo } from './sources';
import { cleanPlatforms, cleanTerm, dueTerms, MAX_TERMS, platformsOf, scoreTerm, TREND_PLATFORM_LABEL } from './terms';

/**
 * Trends in the database (/channels?tab=trends, /api/trends): the words a brand
 * follows, what their searches found, TikTok's rising sounds, and one list of
 * videos rising in the niche — competitors' outliers and search results — each
 * with what was done with it (cloned, offered to a schedule); and the sounds
 * those results use most. Every read takes the brand.
 */

export class TrendError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const UUID = /^[0-9a-f-]{36}$/i;

export type TermRow = typeof trendTerms.$inferSelect;

export async function listTerms(brandId: string) {
  const rows = await db
    .select({
      t: trendTerms,
      found: sql<number>`(select count(*)::int from trend_videos v where v.term_id = trend_terms.id)`,
    })
    .from(trendTerms)
    .where(eq(trendTerms.brandId, brandId))
    .orderBy(trendTerms.createdAt);
  return rows.map(({ t, found }) => ({
    id: t.id,
    term: t.term,
    platforms: platformsOf(t.platforms),
    lastScanAt: t.lastScanAt?.toISOString() ?? null,
    lastScanError: t.lastScanError,
    found: Number(found),
  }));
}
export type TermItem = Awaited<ReturnType<typeof listTerms>>[number];

export async function addTerm(brandId: string, raw: unknown, platforms: unknown, userId: string | null): Promise<TermRow> {
  let term: string;
  try {
    term = cleanTerm(raw);
  } catch (err) {
    throw new TrendError(400, (err as Error).message);
  }
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(trendTerms)
    .where(eq(trendTerms.brandId, brandId));
  if (Number(n) >= MAX_TERMS) throw new TrendError(400, `At most ${MAX_TERMS} keywords: remove one first.`);
  const [row] = await db
    .insert(trendTerms)
    .values({
      brandId,
      term,
      platforms: cleanPlatforms(platforms),
      createdBy: userId,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new TrendError(409, `“${term}” is followed already.`);
  return row;
}

export async function removeTerm(brandId: string, id: string): Promise<void> {
  if (!UUID.test(id)) throw new TrendError(404, 'That keyword is gone.');
  const gone = await db
    .delete(trendTerms)
    .where(and(eq(trendTerms.id, id), eq(trendTerms.brandId, brandId)))
    .returning({ id: trendTerms.id });
  if (!gone.length) throw new TrendError(404, 'That keyword is gone.');
}

export type TermScan = { ok: true; found: number; added: number; errors: string[] } | { ok: false; error: string };

const inflight = new Map<string, Promise<TermScan>>();

/** Search a term now on its platforms (one ScrapeCreators credit each); results stored and scored. Never throws. */
export function scanTermNow(termId: string): Promise<TermScan> {
  const running = inflight.get(termId);
  if (running) return running;
  const p = doScan(termId)
    .catch((err): TermScan => ({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }))
    .finally(() => inflight.delete(termId));
  inflight.set(termId, p);
  return p;
}

async function doScan(termId: string): Promise<TermScan> {
  const [t] = await db.select().from(trendTerms).where(eq(trendTerms.id, termId));
  if (!t) return { ok: false, error: 'That keyword is gone.' };
  const now = new Date();
  const found: FoundVideo[] = [];
  const errors: string[] = [];
  for (const p of platformsOf(t.platforms)) {
    try {
      found.push(...(await searchOn(p, t.term)));
    } catch (err) {
      errors.push(`${TREND_PLATFORM_LABEL[p]}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const error = errors.length ? errors.join('\n').slice(0, 1000) : null;
  if (!found.length) {
    await db
      .update(trendTerms)
      .set({ lastScanAt: now, lastScanError: error ?? 'Nothing found.' })
      .where(eq(trendTerms.id, t.id));
    return errors.length ? { ok: false, error: error! } : { ok: true, found: 0, added: 0, errors };
  }
  const before = new Set(
    (
      await db
        .select({
          k: sql<string>`${trendVideos.platform} || ':' || ${trendVideos.platformId}`,
        })
        .from(trendVideos)
        .where(eq(trendVideos.brandId, t.brandId))
    ).map((r) => r.k),
  );
  // One row per video: a video two searches find keeps the term that found it first.
  const unique = [...new Map(found.map((v) => [`${v.platform}:${v.platformId}`, v])).values()];
  await db
    .insert(trendVideos)
    .values(
      unique.map((v) => ({
        brandId: t.brandId,
        termId: t.id,
        platform: v.platform,
        platformId: v.platformId,
        url: v.url,
        title: v.title,
        handle: v.handle,
        authorUrl: v.authorUrl,
        authorFollowers: v.authorFollowers,
        durationS: v.durationS,
        publishedAt: v.publishedAt,
        thumbnailUrl: v.thumbnailUrl,
        views: v.views,
        likes: v.likes,
        comments: v.comments,
        soundId: v.soundId,
        soundTitle: v.soundTitle,
      })),
    )
    .onConflictDoUpdate({
      target: [trendVideos.brandId, trendVideos.platform, trendVideos.platformId],
      set: {
        title: sql.raw(`case when excluded.title <> '' then excluded.title else trend_videos.title end`),
        thumbnailUrl: sql.raw('coalesce(excluded.thumbnail_url, trend_videos.thumbnail_url)'),
        authorFollowers: sql.raw('coalesce(excluded.author_followers, trend_videos.author_followers)'),
        // A field an earlier answer lacked (a Short yt-dlp could not read then) is filled now.
        handle: sql.raw(`case when trend_videos.handle = '' then excluded.handle else trend_videos.handle end`),
        authorUrl: sql.raw('coalesce(trend_videos.author_url, excluded.author_url)'),
        publishedAt: sql.raw('coalesce(trend_videos.published_at, excluded.published_at)'),
        durationS: sql.raw('coalesce(trend_videos.duration_s, excluded.duration_s)'),
        soundId: sql.raw('coalesce(trend_videos.sound_id, excluded.sound_id)'),
        soundTitle: sql.raw('coalesce(trend_videos.sound_title, excluded.sound_title)'),
        views: sql.raw('coalesce(excluded.views, trend_videos.views)'),
        likes: sql.raw('coalesce(excluded.likes, trend_videos.likes)'),
        comments: sql.raw('coalesce(excluded.comments, trend_videos.comments)'),
        updatedAt: now,
      },
    });
  await rescoreTerm(t.id);
  await db.update(trendTerms).set({ lastScanAt: now, lastScanError: error }).where(eq(trendTerms.id, t.id));
  return {
    ok: true,
    found: unique.length,
    added: unique.filter((v) => !before.has(`${v.platform}:${v.platformId}`)).length,
    errors,
  };
}

/** Scores of a term's results again, against the median of its latest on each platform. */
export async function rescoreTerm(termId: string): Promise<void> {
  const rows = await db
    .select({
      id: trendVideos.id,
      platform: trendVideos.platform,
      views: trendVideos.views,
      likes: trendVideos.likes,
      score: trendVideos.score,
      publishedAt: trendVideos.publishedAt,
      firstSeenAt: trendVideos.firstSeenAt,
    })
    .from(trendVideos)
    .where(eq(trendVideos.termId, termId));
  const { scores } = scoreTerm(
    rows.map((r) => ({
      id: r.id,
      platform: r.platform,
      views: r.views,
      likes: r.likes,
      at: r.publishedAt ?? r.firstSeenAt,
    })),
  );
  for (const r of rows) {
    const s = scores.get(r.id) ?? null;
    if (s !== r.score) await db.update(trendVideos).set({ score: s }).where(eq(trendVideos.id, r.id));
  }
}

/** Search every term of the brand (a schedule's scan, Scan now). */
export async function scanAllTerms(brandId: string, ids?: string[]): Promise<{ scanned: number; failed: string[] }> {
  const list = await db.select({ id: trendTerms.id, term: trendTerms.term }).from(trendTerms).where(eq(trendTerms.brandId, brandId));
  const picked = ids?.length ? list.filter((t) => ids.includes(t.id)) : list;
  const failed: string[] = [];
  for (const t of picked) {
    const r = await scanTermNow(t.id);
    if (!r.ok) failed.push(`${t.term}: ${r.error.split('\n')[0]}`);
  }
  return { scanned: picked.length, failed };
}

/** Terms the daily tick searches next (lib/channels/schedule.ts). */
export async function termsDue(brandId: string, now: Date, everyMs: number, limit: number) {
  const list = await db.select({ id: trendTerms.id, lastScanAt: trendTerms.lastScanAt }).from(trendTerms).where(eq(trendTerms.brandId, brandId));
  return dueTerms(list, now, everyMs, limit);
}

// ---------- sounds ----------

/** A sound counts as rising when this many of the videos found in the window use it. */
export const RISING_SOUND_USES = 3;

/** A sound's page: TikTok's music page, Instagram's audio page. */
function soundUrl(soundId: string): string | null {
  const [p, id] = soundId.split(':');
  if (!id) return null;
  return p === 'tiktok' ? `https://www.tiktok.com/music/-${id}` : p === 'instagram' ? `https://www.instagram.com/reels/audio/${id}/` : null;
}

/**
 * The sounds the keywords' results posted in the last `withinDays` use most:
 * how many of those videos use each, their views, and the best of them.
 * Worked out from what the searches found: no extra credit.
 */
export async function listSounds(brandId: string, withinDays: number) {
  const since = new Date(Date.now() - withinDays * 86_400_000);
  const rows = await db
    .select({
      soundId: trendVideos.soundId,
      soundTitle: trendVideos.soundTitle,
      platform: trendVideos.platform,
      url: trendVideos.url,
      title: trendVideos.title,
      handle: trendVideos.handle,
      views: trendVideos.views,
      score: trendVideos.score,
    })
    .from(trendVideos)
    .where(and(eq(trendVideos.brandId, brandId), isNotNull(trendVideos.soundId), gte(sql`coalesce(${trendVideos.publishedAt}, ${trendVideos.firstSeenAt})`, since)));
  const hidden = await hiddenUrls(brandId);
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.soundId!, [...(by.get(r.soundId!) ?? []), r]);
  return [...by.entries()]
    .map(([soundId, vs]) => {
      const best = [...vs].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
      return {
        soundId,
        platform: best.platform,
        title: vs.find((v) => v.soundTitle)?.soundTitle ?? 'Sound',
        url: soundUrl(soundId),
        videos: vs.length,
        views: vs.reduce((n, v) => n + (v.views ?? 0), 0),
        rising: vs.length >= RISING_SOUND_USES,
        best: {
          url: best.url,
          title: best.title,
          handle: best.handle,
          score: best.score,
        },
      };
    })
    .filter((x) => x.videos >= 2 && !(x.url && hidden.has(x.url)))
    .sort((a, b) => b.videos - a.videos || b.views - a.views)
    .slice(0, 50);
}
export type SoundItem = Awaited<ReturnType<typeof listSounds>>[number];

// ---------- the list ----------

async function hiddenUrls(brandId: string): Promise<Set<string>> {
  return new Set((await db.select({ u: trendHides.url }).from(trendHides).where(eq(trendHides.brandId, brandId))).map((r) => r.u));
}

export async function hideTrend(brandId: string, url: string, userId: string | null): Promise<void> {
  const u = String(url ?? '').trim();
  if (!/^https?:\/\//.test(u)) throw new TrendError(400, 'Give the link to hide.');
  await db
    .insert(trendHides)
    .values({ brandId, url: u.slice(0, 2000), hiddenBy: userId })
    .onConflictDoNothing();
}

export async function unhideTrend(brandId: string, url: string): Promise<void> {
  await db.delete(trendHides).where(and(eq(trendHides.brandId, brandId), eq(trendHides.url, String(url ?? ''))));
}

export type TrendSource = 'all' | 'channels' | 'keywords';

export interface TrendItem {
  /** The row's own id: a channel video's or a search result's. */
  id: string;
  from: 'channel' | 'term';
  /** The competitor channel, or the term that found it. */
  sourceId: string;
  sourceLabel: string;
  platform: string;
  url: string;
  title: string;
  handle: string;
  /** Search results: the poster's profile, and whether we watch that channel already. */
  authorUrl: string | null;
  watched: boolean;
  thumbnailUrl: string | null;
  durationS: number | null;
  views: number | null;
  score: number | null;
  /** null: the site did not say (a search result; it is listed by when it was found). */
  publishedAt: string | null;
  soundTitle: string | null;
  /** Its sound is used by several of the videos found lately (Sounds). */
  soundRising: boolean;
  /** What Claude saw on its cover (lib/trends/look.ts); null: not looked at yet. */
  look: {
    copy: boolean;
    product: string;
    name: string;
    format: string;
    /** Moments of all of it seen (lib/sales/watch.ts): 'bad' would make our product look bad. null: not yet. */
    watched: 'ok' | 'bad' | null;
    /** Why it is bad. */
    why: string;
  } | null;
  /** A video of ours already clones it. */
  cloned: { projectId: string; name: string } | null;
  /** Clone schedules it is offered to, still waiting for a pick. */
  offered: string[];
}

/**
 * Videos rising in the niche, best score first: competitors' videos of
 * `minScore`× their channel's median or more, and search results of
 * `minScore`× their search's median or more, posted in the last `withinDays`.
 */
export async function listTrends(
  brandId: string,
  opts: {
    source: TrendSource;
    withinDays: number;
    minScore: number;
    limit?: number;
  },
): Promise<TrendItem[]> {
  const since = new Date(Date.now() - opts.withinDays * 86_400_000);
  const items: TrendItem[] = [];
  if (opts.source !== 'keywords') {
    const rows = await db
      .select({
        v: channelVideos,
        ch: { id: channels.id, handle: channels.handle, name: channels.name },
      })
      .from(channelVideos)
      .innerJoin(channels, eq(channels.id, channelVideos.channelId))
      .where(
        and(
          eq(channels.brandId, brandId),
          eq(channels.kind, 'competitor'),
          isNotNull(channelVideos.score),
          gte(channelVideos.score, opts.minScore),
          gte(sql`coalesce(${channelVideos.publishedAt}, ${channelVideos.firstSeenAt})`, since),
        ),
      )
      .orderBy(desc(channelVideos.score))
      .limit(200);
    for (const { v, ch } of rows)
      items.push({
        id: v.id,
        from: 'channel',
        sourceId: ch.id,
        sourceLabel: ch.handle,
        platform: '',
        url: v.url,
        title: v.title,
        handle: ch.handle,
        authorUrl: null,
        watched: true,
        thumbnailUrl: v.thumbnailUrl,
        durationS: v.durationS,
        views: v.views,
        score: v.score,
        publishedAt: (v.publishedAt ?? v.firstSeenAt).toISOString(),
        soundTitle: null,
        soundRising: false,
        look: null,
        cloned: null,
        offered: [],
      });
    // The platform is the channel's.
    if (rows.length) {
      const plats = await db
        .select({ id: channels.id, platform: channels.platform })
        .from(channels)
        .where(inArray(channels.id, [...new Set(rows.map((r) => r.ch.id))]));
      const pm = new Map(plats.map((p) => [p.id, p.platform]));
      for (const it of items) it.platform = pm.get(it.sourceId) ?? '';
    }
  }
  if (opts.source !== 'channels') {
    const rows = await db
      .select({ v: trendVideos, term: trendTerms.term })
      .from(trendVideos)
      .innerJoin(trendTerms, eq(trendTerms.id, trendVideos.termId))
      .where(
        and(eq(trendVideos.brandId, brandId), isNotNull(trendVideos.score), gte(trendVideos.score, opts.minScore), gte(sql`coalesce(${trendVideos.publishedAt}, ${trendVideos.firstSeenAt})`, since)),
      )
      .orderBy(desc(trendVideos.score))
      .limit(200);
    const watchedUrls = new Set((await db.select({ u: channels.url }).from(channels).where(eq(channels.brandId, brandId))).map((r) => r.u.toLowerCase().replace(/\/+$/, '')));
    const rising = new Set((await listSounds(brandId, opts.withinDays)).filter((x) => x.rising).map((x) => x.soundId));
    for (const { v, term } of rows)
      items.push({
        id: v.id,
        from: 'term',
        sourceId: v.termId,
        sourceLabel: term,
        platform: v.platform,
        url: v.url,
        title: v.title,
        handle: v.handle,
        authorUrl: v.authorUrl,
        watched: Boolean(v.authorUrl && watchedUrls.has(v.authorUrl.toLowerCase().replace(/\/+$/, ''))),
        thumbnailUrl: v.thumbnailUrl,
        durationS: v.durationS,
        views: v.views,
        score: v.score,
        publishedAt: v.publishedAt?.toISOString() ?? null,
        soundTitle: v.soundTitle,
        soundRising: Boolean(v.soundId && rising.has(v.soundId)),
        look: null,
        cloned: null,
        offered: [],
      });
  }
  const hidden = await hiddenUrls(brandId);
  const seen = new Set<string>();
  const kept = items
    .filter((it) => !hidden.has(it.url))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    // A video a competitor posted and a search found shows once (the channel's row first).
    .filter((it) => {
      const k = cleanVideoUrl(it.url);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, opts.limit ?? 100);
  const urls = kept.map((k) => k.url);
  if (urls.length) {
    const looks = new Map((await db.select().from(trendLooks).where(and(eq(trendLooks.brandId, brandId), inArray(trendLooks.url, urls)))).map((l) => [l.url, l]));
    for (const it of kept) {
      const l = looks.get(it.url);
      if (!l) continue;
      it.look = { copy: l.verdict === 'copy', product: l.product, name: l.name, format: l.format, watched: l.watched === 'ok' || l.watched === 'bad' ? l.watched : null, why: l.why };
      it.thumbnailUrl = l.cover ?? it.thumbnailUrl;
    }
    const made = await db
      .select({
        u: socialProjects.sourceUrl,
        id: socialProjects.id,
        name: socialProjects.name,
      })
      .from(socialProjects)
      .where(and(eq(socialProjects.brandId, brandId), inArray(socialProjects.sourceUrl, urls)))
      .orderBy(desc(socialProjects.createdAt));
    const byUrl = new Map<string, { projectId: string; name: string }>();
    for (const m of made) if (m.u && !byUrl.has(m.u)) byUrl.set(m.u, { projectId: m.id, name: m.name });
    const offers = await db
      .select({ u: scheduleProposals.url, name: schedules.name })
      .from(scheduleProposals)
      .innerJoin(schedules, eq(schedules.id, scheduleProposals.scheduleId))
      .where(and(eq(scheduleProposals.brandId, brandId), eq(scheduleProposals.status, 'open'), inArray(scheduleProposals.url, urls)));
    for (const it of kept) {
      it.cloned = byUrl.get(it.url) ?? null;
      it.offered = offers.filter((o) => o.u === it.url).map((o) => o.name);
    }
  }
  return kept;
}

/**
 * Offer one trend to a clone schedule: it waits at the top of Schedules for a
 * person to pick the product and clone it, like the outliers the schedule finds.
 */
export async function offerToSchedule(brandId: string, scheduleId: string, item: { from: string; id: string }): Promise<{ scheduleName: string }> {
  if (!UUID.test(scheduleId) || !UUID.test(item.id)) throw new TrendError(400, 'Pick a clone schedule.');
  const [s] = await db
    .select()
    .from(schedules)
    .where(and(eq(schedules.id, scheduleId), eq(schedules.brandId, brandId)));
  if (!s || s.kind !== 'clone_outliers') throw new TrendError(400, 'Pick one of the Clone new outliers schedules.');
  let row: {
    channelVideoId: string | null;
    url: string;
    title: string;
    handle: string;
    platform: string;
    score: number | null;
    views: number | null;
    thumbnailUrl: string | null;
    publishedAt: Date | null;
  } | null = null;
  if (item.from === 'channel') {
    const [r] = await db
      .select({
        v: channelVideos,
        handle: channels.handle,
        platform: channels.platform,
      })
      .from(channelVideos)
      .innerJoin(channels, eq(channels.id, channelVideos.channelId))
      .where(and(eq(channelVideos.id, item.id), eq(channels.brandId, brandId)));
    if (r)
      row = {
        channelVideoId: r.v.id,
        url: r.v.url,
        title: r.v.title,
        handle: r.handle,
        platform: r.platform,
        score: r.v.score,
        views: r.v.views,
        thumbnailUrl: r.v.thumbnailUrl,
        publishedAt: r.v.publishedAt,
      };
  } else {
    const [v] = await db
      .select()
      .from(trendVideos)
      .where(and(eq(trendVideos.id, item.id), eq(trendVideos.brandId, brandId)));
    if (v)
      row = {
        channelVideoId: null,
        url: v.url,
        title: v.title,
        handle: v.handle,
        platform: v.platform,
        score: v.score,
        views: v.views,
        thumbnailUrl: v.thumbnailUrl,
        publishedAt: v.publishedAt,
      };
  }
  if (!row) throw new TrendError(404, 'That video is gone — reload the page.');
  const added = await db
    .insert(scheduleProposals)
    .values({ scheduleId: s.id, brandId, ...row })
    .onConflictDoNothing()
    .returning({ id: scheduleProposals.id });
  if (!added.length) throw new TrendError(409, `“${s.name}” has offered this video already.`);
  return { scheduleName: s.name };
}
