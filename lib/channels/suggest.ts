import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, channelVideos, postSuggestions, runs } from '../db/schema';
import { suggestMatches, type MatchCandidate } from './match';
import { ChannelError } from './errors';

/**
 * Posts found on one of our channels that are probably app videos tagged to it
 * (scored by ./match.ts): kept in post_suggestions after each scan, shown on the
 * channel page as "Suggested: <video> [Confirm] [Not this]". Confirm links the
 * post the same way Link to app video does (store.updateVideo → the tag becomes
 * published); Not this is remembered, so that pair never comes back.
 */

/** Posts this recent (published, else first seen) are matched; older ones are left alone. */
const RECENT_DAYS = 45;

type Raw = Record<string, unknown>;
const rowsOf = (res: unknown): Raw[] => (res as { rows?: Raw[] }).rows ?? (res as Raw[]);

/** The videos tagged to this channel and still to post there, as match candidates. */
async function candidates(channelId: string): Promise<MatchCandidate[]> {
  const raw = rowsOf(
    await db.execute(sql`
      select vt.id as target_id, vt.run_id, vt.planned_at, vt.caption, vt.hashtags, r.name,
        coalesce(
          (select e.duration_s from export_versions e where e.run_id = vt.run_id and e.native order by e.created_at desc limit 1),
          r.audio_seconds) as duration_s
      from video_targets vt join runs r on r.id = vt.run_id
      where vt.channel_id = ${channelId} and vt.status = 'planned' and vt.run_id is not null`),
  );
  return raw.map((r) => ({
    runId: String(r.run_id),
    targetId: String(r.target_id),
    plannedAt: r.planned_at ? new Date(String(r.planned_at)) : null,
    durationS: r.duration_s == null ? null : Number(r.duration_s),
    text: [r.name, r.caption, r.hashtags].filter(Boolean).join(' '),
  }));
}

/**
 * Work out the suggestions of one of our channels again: each recent post not
 * linked to an app video against the videos still to post there. Guesses that
 * no longer hold (post linked, tag posted or gone) are dropped; dismissed ones stay.
 * Returns how many open suggestions the channel has. Never throws.
 */
export async function suggestForChannel(channelId: string): Promise<number> {
  try {
    const [c] = await db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, channelId));
    if (!c || c.kind !== 'own') return 0;
    // Stale open guesses: the post got its app video, or the run is not to post here any more.
    await db.execute(sql`
      delete from post_suggestions ps using channel_videos v
      where ps.channel_video_id = v.id and v.channel_id = ${channelId} and ps.status = 'open'
        and (v.run_id is not null or not exists (
          select 1 from video_targets vt where vt.run_id = ps.run_id and vt.channel_id = ${channelId} and vt.status = 'planned'))`);
    const cands = await candidates(channelId);
    if (cands.length) {
      const posts = await db
        .select({ id: channelVideos.id, publishedAt: channelVideos.publishedAt, firstSeenAt: channelVideos.firstSeenAt, durationS: channelVideos.durationS, title: channelVideos.title })
        .from(channelVideos)
        .where(
          and(
            eq(channelVideos.channelId, channelId),
            isNull(channelVideos.runId),
            sql`coalesce(${channelVideos.publishedAt}, ${channelVideos.firstSeenAt}) > now() - make_interval(days => ${RECENT_DAYS})`,
          ),
        );
      for (const p of posts) {
        const found = suggestMatches({ publishedAt: p.publishedAt ?? p.firstSeenAt, durationS: p.durationS, title: p.title }, cands);
        if (!found.length) continue;
        await db
          .insert(postSuggestions)
          .values(found.map((f) => ({ channelVideoId: p.id, runId: f.runId, targetId: f.targetId, score: f.score, reasons: f.reasons })))
          // A pair already there keeps its status (a dismissed one is never re-opened); an open one takes the new score.
          .onConflictDoUpdate({
            target: [postSuggestions.channelVideoId, postSuggestions.runId],
            set: { score: sql.raw('excluded.score'), reasons: sql.raw('excluded.reasons'), targetId: sql.raw('excluded.target_id') },
            setWhere: sql`post_suggestions.status = 'open'`,
          });
      }
    }
    const [n] = rowsOf(
      await db.execute(sql`
        select count(distinct ps.channel_video_id)::int as n from post_suggestions ps join channel_videos v on v.id = ps.channel_video_id
        where v.channel_id = ${channelId} and ps.status = 'open' and v.run_id is null`),
    );
    return Number(n?.n ?? 0);
  } catch (err) {
    console.warn(`[channels] suggestions not worked out for ${channelId}: ${err instanceof Error ? err.message : err}`);
    return 0;
  }
}

/** The suggested video is still to post on the post's channel (it may have been posted, skipped or untagged since the scan). */
const stillToPost = sql`exists (select 1 from video_targets vt where vt.run_id = ${postSuggestions.runId} and vt.channel_id = ${channelVideos.channelId} and vt.status = 'planned')`;

export interface SuggestionItem {
  id: string;
  runId: string;
  runName: string;
  score: number;
  reasons: string[];
}

/** A channel's open suggestions by post id, best first. */
export async function suggestionsOf(channelId: string): Promise<Record<string, SuggestionItem[]>> {
  const rows = await db
    .select({ id: postSuggestions.id, postId: postSuggestions.channelVideoId, runId: postSuggestions.runId, runName: runs.name, score: postSuggestions.score, reasons: postSuggestions.reasons })
    .from(postSuggestions)
    .innerJoin(channelVideos, eq(channelVideos.id, postSuggestions.channelVideoId))
    .innerJoin(runs, eq(runs.id, postSuggestions.runId))
    .where(and(eq(channelVideos.channelId, channelId), eq(postSuggestions.status, 'open'), isNull(channelVideos.runId), stillToPost))
    .orderBy(desc(postSuggestions.score));
  const out: Record<string, SuggestionItem[]> = {};
  for (const r of rows) (out[r.postId] ??= []).push({ id: r.id, runId: r.runId, runName: r.runName, score: r.score, reasons: r.reasons ?? [] });
  return out;
}

/** How many posts of each channel wait for a suggestion to be confirmed (the channel card's badge). */
export async function suggestionCounts(channelIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!channelIds.length) return out;
  const rows = await db
    .select({ channelId: channelVideos.channelId, n: sql<number>`count(distinct ${postSuggestions.channelVideoId})::int` })
    .from(postSuggestions)
    .innerJoin(channelVideos, eq(channelVideos.id, postSuggestions.channelVideoId))
    .where(and(inArray(channelVideos.channelId, channelIds), eq(postSuggestions.status, 'open'), isNull(channelVideos.runId), stillToPost))
    .groupBy(channelVideos.channelId);
  for (const r of rows) out.set(r.channelId, Number(r.n));
  return out;
}

/** One suggestion of the brand, with its post and channel. */
export async function getSuggestion(brandId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select({ s: postSuggestions, post: channelVideos, channel: channels })
    .from(postSuggestions)
    .innerJoin(channelVideos, eq(channelVideos.id, postSuggestions.channelVideoId))
    .innerJoin(channels, eq(channels.id, channelVideos.channelId))
    .where(and(eq(postSuggestions.id, id), eq(channels.brandId, brandId)));
  return row ?? null;
}

/** Not this: the pair is remembered and never suggested again. */
export async function dismissSuggestion(id: string): Promise<void> {
  await db.update(postSuggestions).set({ status: 'dismissed' }).where(eq(postSuggestions.id, id));
}

/**
 * Confirm: the post is linked to the app video through the same path as Link to
 * app video (its tag on the channel becomes published), and the guesses it settles go.
 */
export async function confirmSuggestion(brandId: string, id: string, userId: string | null): Promise<{ postId: string; runId: string }> {
  const row = await getSuggestion(brandId, id);
  if (!row || row.s.status !== 'open') throw new ChannelError(404, 'That suggestion is gone — reload the page.');
  if (row.post.runId) throw new ChannelError(409, 'That post is already linked to an app video.');
  const { updateVideo } = await import('./store');
  await updateVideo(brandId, row.post, { runId: row.s.runId }, userId);
  // This post is settled, and this video is posted on this channel now.
  await db.delete(postSuggestions).where(and(eq(postSuggestions.channelVideoId, row.post.id), eq(postSuggestions.status, 'open')));
  await db.execute(sql`
    delete from post_suggestions ps using channel_videos v
    where ps.channel_video_id = v.id and v.channel_id = ${row.channel.id} and ps.run_id = ${row.s.runId} and ps.status = 'open'`);
  return { postId: row.post.id, runId: row.s.runId };
}

