import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db';
import { channelNotices, channels, channelVideos, runs, socialProjects, videoTargets } from '../db/schema';
import { notifyEvent, readSettings, type AccountEventKind } from '../notify';
import { managersOf } from './access';
import type { Platform } from './platform';
import { digestText, localDay, noticeKey, outlierText, pickOutliers, readyText } from './noticeText';

/**
 * Telegram / webhook notices about channels (Settings › Notifications, group
 * Channels), through lib/notify: a video tagged to one of our channels is ready
 * to post; a competitor has a new outlier; the day's posts still to go out.
 * Each is claimed once in channel_notices before it goes out, so it is never
 * sent twice — not by the app and the worker, not by a second scan. Never throws.
 */

/** Claim these keys; returns the ones that were not claimed before. */
async function claim(keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const rows = await db.insert(channelNotices).values(keys.map((key) => ({ key }))).onConflictDoNothing().returning({ key: channelNotices.key });
  return new Set(rows.map((r) => r.key));
}

const link = (path: string) => {
  const base = process.env.APP_URL?.replace(/\/$/, '');
  return base ? `${base}${path}` : path;
};

async function send(kind: AccountEventKind, key: string, text: string): Promise<void> {
  await notifyEvent({ at: Date.now(), account: `channel:${key}`, kind, text });
}

/**
 * A video was exported (lib/notify/runs.ts, video-ready): for each of our
 * channels it is tagged to and still to post on, "Ready to post on …" once.
 */
export async function notifyTargetsReady(runId: string): Promise<void> {
  try {
    const rows = await db
      .select({ t: videoTargets, c: channels, name: runs.name })
      .from(videoTargets)
      .innerJoin(channels, eq(channels.id, videoTargets.channelId))
      .innerJoin(runs, eq(runs.id, videoTargets.runId))
      .where(and(eq(videoTargets.runId, runId), eq(videoTargets.status, 'planned')));
    if (!rows.length) return;
    const fresh = await claim(rows.map((r) => noticeKey.ready(r.t.id)));
    const todo = rows.filter((r) => fresh.has(noticeKey.ready(r.t.id)));
    if (!todo.length) return;
    const managers = await managersOf(todo.map((r) => r.c.id));
    for (const r of todo)
      await send(
        'channel-ready',
        noticeKey.ready(r.t.id),
        readyText({
          channel: { platform: r.c.platform as Platform, handle: r.c.handle, name: r.c.name },
          video: r.name,
          managers: (managers.get(r.c.id) ?? []).map((m) => m.username),
          plannedAt: r.t.plannedAt,
          link: link(`/channels/${r.c.id}`),
        }),
      );
  } catch (err) {
    console.warn(`[channels] ready notices for ${runId} not sent: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * After a competitor's scan: its outliers not told about yet. A first scan only
 * remembers them (everything is new then); later, the recent ones go out, best first.
 */
export async function notifyNewOutliers(channelId: string, firstScan: boolean): Promise<number> {
  try {
    const [c] = await db.select().from(channels).where(eq(channels.id, channelId));
    if (!c || c.kind !== 'competitor') return 0;
    const rows = await db
      .select({ id: channelVideos.id, url: channelVideos.url, title: channelVideos.title, views: channelVideos.views, score: channelVideos.score, publishedAt: channelVideos.publishedAt, firstSeenAt: channelVideos.firstSeenAt })
      .from(channelVideos)
      .where(and(eq(channelVideos.channelId, c.id), eq(channelVideos.outlier, true)));
    if (!rows.length) return 0;
    const told = await db
      .select({ key: channelNotices.key })
      .from(channelNotices)
      .where(inArray(channelNotices.key, rows.map((r) => noticeKey.outlier(r.id))));
    const toldIds = new Set(told.map((t) => t.key.slice('outlier:'.length)));
    const { send: out, remember } = pickOutliers(
      rows.map((r) => ({ ...r, at: r.publishedAt ?? r.firstSeenAt })),
      toldIds,
      new Date(),
      firstScan,
    );
    await claim(remember.map((r) => noticeKey.outlier(r.id)));
    const fresh = await claim(out.map((r) => noticeKey.outlier(r.id)));
    let sent = 0;
    for (const r of out) {
      if (!fresh.has(noticeKey.outlier(r.id))) continue;
      await send('channel-outlier', noticeKey.outlier(r.id), outlierText({ channel: { platform: c.platform as Platform, handle: c.handle, name: c.name }, title: r.title, views: r.views, score: r.score, url: r.url }));
      sent++;
    }
    return sent;
  } catch (err) {
    console.warn(`[channels] outlier notices for ${channelId} not sent: ${err instanceof Error ? err.message : err}`);
    return 0;
  }
}

/** The digest goes from this hour on (server time), once a day. */
export const DIGEST_HOUR = 8;

/** Called by the channel schedule (every 30 min): today's posts not yet posted, once a day, when turned on. */
export async function maybeSendDigest(brandId: string, now = new Date()): Promise<void> {
  try {
    const s = readSettings();
    if (!s.kinds['channel-digest'] || (!s.telegram && !s.webhook) || now.getHours() < DIGEST_HOUR) return;
    const key = noticeKey.digest(brandId, localDay(now));
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const rows = await db
      .select({ t: videoTargets, c: channels, runName: runs.name, projectName: socialProjects.name })
      .from(videoTargets)
      .innerJoin(channels, eq(channels.id, videoTargets.channelId))
      .leftJoin(runs, eq(runs.id, videoTargets.runId))
      .leftJoin(socialProjects, eq(socialProjects.id, videoTargets.projectId))
      .where(and(eq(videoTargets.brandId, brandId), eq(videoTargets.status, 'planned'), gte(videoTargets.plannedAt, start), lt(videoTargets.plannedAt, end)))
      .orderBy(sql`${videoTargets.plannedAt} asc`);
    if (!(await claim([key])).has(key)) return;
    const text = digestText(
      rows.map((r) => ({ channel: { platform: r.c.platform as Platform, handle: r.c.handle, name: r.c.name }, video: r.runName ?? r.projectName ?? 'Video', plannedAt: r.t.plannedAt! })),
      link('/channels/calendar'),
    );
    // Nothing planned today: nothing is sent (the day is claimed all the same).
    if (text) await send('channel-digest', key, text);
  } catch (err) {
    console.warn(`[channels] daily digest not sent: ${err instanceof Error ? err.message : err}`);
  }
}
