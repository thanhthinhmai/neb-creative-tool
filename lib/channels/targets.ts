import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { channels, channelVideos, runs, socialProjects, videoTargets } from '../db/schema';
import type { Platform } from './platform';
import { channelName } from './format';
import { ChannelError } from './errors';
import { duplicateText, duplicateWarnings, nextStatus, seesAll, sortChips, TARGET_REFUSED, type DupChannel, type TargetChip, type TargetStatus, type Viewer } from './rules';
import { managedOf } from './access';

/**
 * Videos tagged to our channels (video_targets): one row per (video, channel),
 * set at creation on the project and carried to its run, or later on the run.
 * Each keeps what posting will need (caption, hashtags, planned time) and its
 * status: planned → published when a post on that channel is linked to the
 * run (Mark as published, Mark as posted, Link to app video), back to planned
 * when unlinked; skipped by hand. Part B (calendar, auto-matching, notices,
 * reports) reads and writes the same rows.
 */

const UUID = /^[0-9a-f-]{36}$/i;
export type TargetRow = typeof videoTargets.$inferSelect;

/** One tag as the dialogs and the API show it. */
export interface TargetItem {
  id: string;
  channelId: string;
  channel: { id: string; platform: Platform; handle: string; name: string | null; url: string };
  runId: string | null;
  projectId: string | null;
  caption: string | null;
  hashtags: string | null;
  plannedAt: string | null;
  status: TargetStatus;
  channelVideoId: string | null;
  post: { url: string; views: number | null } | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The fields a person sets on one tag. */
export interface TargetFields {
  caption?: string | null;
  hashtags?: string | null;
  plannedAt?: Date | null;
}

/** Our channels of the brand among these ids (anything else is dropped). */
export async function ownChannelIds(brandId: string, ids: string[]): Promise<string[]> {
  const list = [...new Set(ids.filter((x) => UUID.test(x)))];
  if (!list.length) return [];
  const rows = await db
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.brandId, brandId), eq(channels.kind, 'own'), inArray(channels.id, list)));
  const ok = new Set(rows.map((r) => r.id));
  return list.filter((x) => ok.has(x));
}

/** Our channels of the brand for a picker: everyone sees all of them; the ones the person manages first. */
export async function ownChannelChoices(brandId: string, viewer: Viewer) {
  const rows = await db
    .select({ id: channels.id, platform: channels.platform, handle: channels.handle, name: channels.name, url: channels.url })
    .from(channels)
    .where(and(eq(channels.brandId, brandId), eq(channels.kind, 'own')))
    .orderBy(asc(channels.createdAt));
  const managed = await managedOf(viewer);
  const marked = rows.map((r) => ({ ...r, platform: r.platform as Platform, managed: managed.includes(r.id) }));
  return [...marked.filter((c) => c.managed), ...marked.filter((c) => !c.managed)];
}

function toItem(t: TargetRow, c: typeof channels.$inferSelect, v: { url: string; views: number | null } | null): TargetItem {
  return {
    id: t.id,
    channelId: t.channelId,
    channel: { id: c.id, platform: c.platform as Platform, handle: c.handle, name: c.name, url: c.url },
    runId: t.runId,
    projectId: t.projectId,
    caption: t.caption,
    hashtags: t.hashtags,
    plannedAt: t.plannedAt?.toISOString() ?? null,
    status: t.status,
    channelVideoId: t.channelVideoId,
    post: v,
    createdBy: t.createdBy,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

/** The tags of one video (a run, or a project not made yet), with their channel and linked post. */
export async function targetsOf(brandId: string, of: { runId?: string | null; projectId?: string | null }): Promise<TargetItem[]> {
  const cond = of.runId ? eq(videoTargets.runId, of.runId) : of.projectId ? eq(videoTargets.projectId, of.projectId) : null;
  if (!cond) return [];
  const rows = await db
    .select({ t: videoTargets, c: channels, url: channelVideos.url, views: channelVideos.views })
    .from(videoTargets)
    .innerJoin(channels, eq(channels.id, videoTargets.channelId))
    .leftJoin(channelVideos, eq(channelVideos.id, videoTargets.channelVideoId))
    .where(and(cond, eq(videoTargets.brandId, brandId)))
    .orderBy(asc(videoTargets.createdAt));
  return rows.map((r) => toItem(r.t, r.c, r.url ? { url: r.url, views: r.views } : null));
}

/** The run a project became, if it did. */
async function runOfProject(projectId: string): Promise<string | null> {
  const [p] = await db.select({ runId: socialProjects.runId }).from(socialProjects).where(eq(socialProjects.id, projectId));
  return p?.runId ?? null;
}

/**
 * Tag one video with these channels (adds what is missing, changes nothing
 * already there). For a project that already has its run the run is tagged too.
 */
export async function tagVideo(brandId: string, of: { runId?: string | null; projectId?: string | null }, channelIds: string[], createdBy: string | null): Promise<number> {
  const ids = await ownChannelIds(brandId, channelIds);
  if (!ids.length) return 0;
  const runId = of.runId ?? (of.projectId ? await runOfProject(of.projectId) : null);
  const existing = await db
    .select({ channelId: videoTargets.channelId })
    .from(videoTargets)
    .where(runId ? eq(videoTargets.runId, runId) : eq(videoTargets.projectId, of.projectId!));
  const have = new Set(existing.map((e) => e.channelId));
  const add = ids.filter((c) => !have.has(c));
  if (!add.length) return 0;
  await db
    .insert(videoTargets)
    .values(add.map((channelId) => ({ brandId, channelId, runId, projectId: of.projectId ?? null, createdBy })))
    .onConflictDoNothing();
  return add.length;
}

/**
 * Set one video's tags to exactly these (the Channels… dialog): each listed
 * channel kept or added with its caption, hashtags and planned time; any other
 * tag removed — except a published one, which is kept (its post stays linked):
 * those come back in `kept`.
 */
export async function setVideoTargets(
  brandId: string,
  of: { runId?: string | null; projectId?: string | null },
  list: ({ channelId: string } & TargetFields)[],
  createdBy: string | null,
): Promise<{ targets: TargetItem[]; kept: string[] }> {
  const runId = of.runId ?? (of.projectId ? await runOfProject(of.projectId) : null);
  const where = runId ? eq(videoTargets.runId, runId) : eq(videoTargets.projectId, of.projectId!);
  const allowed = new Set(await ownChannelIds(brandId, list.map((l) => l.channelId)));
  const wanted = list.filter((l) => allowed.has(l.channelId));
  const now = new Date();
  const current = await db.select().from(videoTargets).where(where);
  const kept: string[] = [];
  for (const t of current) {
    if (wanted.some((w) => w.channelId === t.channelId)) continue;
    if (t.status === 'published') kept.push(t.channelId);
    else await db.delete(videoTargets).where(eq(videoTargets.id, t.id));
  }
  for (const w of wanted) {
    const had = current.find((t) => t.channelId === w.channelId);
    const fields = {
      ...(w.caption !== undefined ? { caption: w.caption } : {}),
      ...(w.hashtags !== undefined ? { hashtags: w.hashtags } : {}),
      ...(w.plannedAt !== undefined ? { plannedAt: w.plannedAt } : {}),
    };
    if (had) {
      if (Object.keys(fields).length) await db.update(videoTargets).set({ ...fields, updatedAt: now }).where(eq(videoTargets.id, had.id));
    } else
      await db
        .insert(videoTargets)
        .values({ brandId, channelId: w.channelId, runId, projectId: of.projectId ?? null, createdBy, ...fields })
        .onConflictDoNothing();
  }
  return { targets: await targetsOf(brandId, runId ? { runId } : of), kept };
}

/** Tag or untag several videos at once (Tag channels on the library's bar). Published tags are never removed. */
export async function tagMany(brandId: string, runIds: string[], add: string[], remove: string[], createdBy: string | null): Promise<{ added: number; removed: number; kept: number }> {
  const ids = runIds.filter((x) => UUID.test(x));
  let added = 0;
  for (const runId of ids) added += await tagVideo(brandId, { runId }, add, createdBy);
  let removed = 0;
  let kept = 0;
  const drop = remove.filter((x) => UUID.test(x));
  if (ids.length && drop.length) {
    const rows = await db
      .select({ id: videoTargets.id, status: videoTargets.status })
      .from(videoTargets)
      .where(and(eq(videoTargets.brandId, brandId), inArray(videoTargets.runId, ids), inArray(videoTargets.channelId, drop)));
    const gone = rows.filter((r) => r.status !== 'published').map((r) => r.id);
    kept = rows.length - gone.length;
    if (gone.length) await db.delete(videoTargets).where(inArray(videoTargets.id, gone));
    removed = gone.length;
  }
  return { added, removed, kept };
}

/** A project has become a run: its tags are the run's now (lib/social/build.ts). Never throws. */
export async function carryTargets(projectId: string, runId: string): Promise<void> {
  try {
    await db
      .update(videoTargets)
      .set({ runId, updatedAt: new Date() })
      .where(and(eq(videoTargets.projectId, projectId), isNull(videoTargets.runId)));
  } catch (err) {
    console.warn(`[channels] tags of project ${projectId} not carried to run ${runId}: ${err instanceof Error ? err.message : err}`);
  }
}

/** A project is being deleted: its tags that never reached a run go with it (a run's tags stay). */
export async function dropProjectTargets(projectId: string): Promise<void> {
  await db.delete(videoTargets).where(and(eq(videoTargets.projectId, projectId), isNull(videoTargets.runId)));
}

export async function getTarget(brandId: string, id: string): Promise<TargetRow | null> {
  if (!UUID.test(id)) return null;
  const [t] = await db.select().from(videoTargets).where(and(eq(videoTargets.id, id), eq(videoTargets.brandId, brandId)));
  return t ?? null;
}

/** Change one tag: its caption, hashtags, planned time, or skip it / put it back to post. */
export async function updateTarget(t: TargetRow, patch: TargetFields & { status?: 'planned' | 'skipped' }): Promise<TargetRow> {
  const set: Partial<typeof videoTargets.$inferInsert> = { updatedAt: new Date() };
  if (patch.caption !== undefined) set.caption = patch.caption;
  if (patch.hashtags !== undefined) set.hashtags = patch.hashtags;
  if (patch.plannedAt !== undefined) set.plannedAt = patch.plannedAt;
  if (patch.status) {
    const s = nextStatus(t.status, patch.status === 'skipped' ? 'skip' : 'plan');
    if (!s) throw new ChannelError(409, TARGET_REFUSED);
    set.status = s;
  }
  const [row] = await db.update(videoTargets).set(set).where(eq(videoTargets.id, t.id)).returning();
  return row;
}

/** Untag: refused for a published one (its post is linked). */
export async function deleteTarget(t: TargetRow): Promise<void> {
  if (t.status === 'published') throw new ChannelError(409, TARGET_REFUSED);
  await db.delete(videoTargets).where(eq(videoTargets.id, t.id));
}

/**
 * A post on one of our channels was linked to a run, unlinked, or moved to
 * another run: the matching tags follow. Linked → the (run, channel) tag is
 * published and points at the post, made if the video was not tagged there;
 * any tag that pointed at this post for another run goes back to planned (or
 * to another post of that run on the channel, if there is one).
 * Competitors' channels have no tags. Never throws: filing the post matters more.
 */
export async function syncTargetsForPost(postId: string, createdBy: string | null = null): Promise<void> {
  try {
    const [row] = await db
      .select({ v: channelVideos, c: channels })
      .from(channelVideos)
      .innerJoin(channels, eq(channels.id, channelVideos.channelId))
      .where(eq(channelVideos.id, postId));
    if (!row) return;
    const { v, c } = row;
    const now = new Date();
    // Tags that pointed at this post for a run it is no longer linked to.
    const stale = await db
      .select()
      .from(videoTargets)
      .where(and(eq(videoTargets.channelVideoId, v.id), v.runId ? ne(videoTargets.runId, v.runId) : sql`true`));
    for (const t of stale) await unlinkTarget(t, v.id, now);
    if (!v.runId || c.kind !== 'own') return;
    const status = nextStatus('planned', 'link')!;
    const [had] = await db
      .select()
      .from(videoTargets)
      .where(and(eq(videoTargets.runId, v.runId), eq(videoTargets.channelId, c.id)));
    if (had) {
      if (had.status !== status || had.channelVideoId !== v.id)
        await db.update(videoTargets).set({ status, channelVideoId: v.id, updatedAt: now }).where(eq(videoTargets.id, had.id));
    } else
      await db
        .insert(videoTargets)
        .values({ brandId: c.brandId, channelId: c.id, runId: v.runId, status, channelVideoId: v.id, createdBy })
        .onConflictDoNothing();
  } catch (err) {
    console.warn(`[channels] tags not updated for post ${postId}: ${err instanceof Error ? err.message : err}`);
  }
}

/** A tag losing its post: another post of the same run on that channel takes over, else it is to post again. */
async function unlinkTarget(t: TargetRow, postId: string, now: Date): Promise<void> {
  const [other] = t.runId
    ? await db
        .select({ id: channelVideos.id })
        .from(channelVideos)
        .where(and(eq(channelVideos.channelId, t.channelId), eq(channelVideos.runId, t.runId), ne(channelVideos.id, postId)))
        .orderBy(desc(channelVideos.firstSeenAt))
        .limit(1)
    : [];
  if (other) await db.update(videoTargets).set({ channelVideoId: other.id, updatedAt: now }).where(eq(videoTargets.id, t.id));
  else await db.update(videoTargets).set({ status: nextStatus(t.status, 'unlink')!, channelVideoId: null, updatedAt: now }).where(eq(videoTargets.id, t.id));
}

/** A post is about to be removed from a channel's list: its tags are unlinked first. */
export async function releasePost(postId: string): Promise<void> {
  const now = new Date();
  for (const t of await db.select().from(videoTargets).where(eq(videoTargets.channelVideoId, postId))) await unlinkTarget(t, postId, now);
}

/**
 * The library cards' chips: each run's tags with their status, planned time
 * and the linked post's views, plus posts filed before tags existed (a link
 * with no tag row). Ordered to post first (soonest), posted, skipped.
 */
export async function chipsForRuns(brandId: string, runIds: string[]): Promise<Map<string, TargetChip[]>> {
  const ids = runIds.filter((x) => UUID.test(x));
  const out = new Map<string, TargetChip[]>();
  if (!ids.length) return out;
  const tagged = await db
    .select({
      id: videoTargets.id,
      runId: videoTargets.runId,
      channelId: channels.id,
      platform: channels.platform,
      handle: channels.handle,
      name: channels.name,
      status: videoTargets.status,
      plannedAt: videoTargets.plannedAt,
      url: channelVideos.url,
      views: channelVideos.views,
    })
    .from(videoTargets)
    .innerJoin(channels, eq(channels.id, videoTargets.channelId))
    .leftJoin(channelVideos, eq(channelVideos.id, videoTargets.channelVideoId))
    .where(and(eq(videoTargets.brandId, brandId), inArray(videoTargets.runId, ids)));
  const posts = await db
    .select({ runId: channelVideos.runId, channelId: channels.id, platform: channels.platform, handle: channels.handle, name: channels.name, url: channelVideos.url, views: channelVideos.views })
    .from(channelVideos)
    .innerJoin(channels, eq(channels.id, channelVideos.channelId))
    .where(and(inArray(channelVideos.runId, ids), eq(channels.brandId, brandId)))
    .orderBy(desc(channelVideos.firstSeenAt));
  for (const t of tagged) {
    if (!t.runId) continue;
    const list = out.get(t.runId) ?? [];
    list.push({
      id: t.id,
      channelId: t.channelId,
      platform: t.platform as Platform,
      channel: channelName(t),
      status: t.status,
      plannedAt: t.plannedAt?.toISOString() ?? null,
      url: t.url ?? null,
      views: t.views ?? null,
    });
    out.set(t.runId, list);
  }
  for (const p of posts) {
    if (!p.runId) continue;
    const list = out.get(p.runId) ?? [];
    if (list.some((x) => x.channelId === p.channelId)) continue;
    list.push({ id: null, channelId: p.channelId, platform: p.platform as Platform, channel: channelName(p), status: 'published', plannedAt: null, url: p.url, views: p.views });
    out.set(p.runId, list);
  }
  for (const [k, list] of out) out.set(k, sortChips(list));
  return out;
}

/** One video waiting to be posted on a channel (its To post list). */
export interface ToPostItem {
  id: string;
  status: 'planned' | 'skipped';
  caption: string | null;
  hashtags: string | null;
  plannedAt: string | null;
  run: { id: string; name: string; status: string; frame: string | null } | null;
  project: { id: string; name: string } | null;
  /**
   * A draft that failed before it became a run (project status failed): the
   * video will not be made as it is. Shown muted as "Failed — not made", not
   * counted as waiting and never overdue; Skip takes it off the list.
   */
  failed: boolean;
  /** Our other channels on the same platform this video is tagged to or posted on ("also on @x"). */
  alsoOn: { label: string; status: 'planned' | 'published' }[];
}

/** A channel's tagged videos not posted yet: planned ones by planned time (unplanned last), then skipped. */
export async function toPost(channelId: string): Promise<ToPostItem[]> {
  const [me] = await db.select({ platform: channels.platform }).from(channels).where(eq(channels.id, channelId));
  const rows = await db
    .select({
      t: videoTargets,
      runName: runs.name,
      runStatus: runs.status,
      projectName: socialProjects.name,
      projectStatus: socialProjects.status,
      frame: sql<string | null>`(select s.frame_url from segments s where s.run_id = ${videoTargets.runId} and s.index = 0 limit 1)`,
    })
    .from(videoTargets)
    .leftJoin(runs, eq(runs.id, videoTargets.runId))
    .leftJoin(socialProjects, eq(socialProjects.id, videoTargets.projectId))
    .where(and(eq(videoTargets.channelId, channelId), ne(videoTargets.status, 'published')))
    .orderBy(
      sql`case when ${videoTargets.status} = 'planned' then 0 else 1 end`,
      sql`${videoTargets.plannedAt} asc nulls last`,
      asc(videoTargets.createdAt),
    );
  // The same video on our other channels of this platform: "also on @x".
  const runIds = rows.map((r) => r.t.runId).filter((x): x is string => Boolean(x));
  const projectIds = rows.map((r) => r.t.projectId).filter((x): x is string => Boolean(x));
  const ofVideos = [runIds.length ? inArray(videoTargets.runId, runIds) : null, projectIds.length ? inArray(videoTargets.projectId, projectIds) : null].filter((x): x is NonNullable<typeof x> => x !== null);
  const siblings =
    me && ofVideos.length
      ? await db
          .select({ runId: videoTargets.runId, projectId: videoTargets.projectId, status: videoTargets.status, handle: channels.handle, name: channels.name })
          .from(videoTargets)
          .innerJoin(channels, eq(channels.id, videoTargets.channelId))
          .where(and(ne(videoTargets.channelId, channelId), eq(channels.platform, me.platform), ne(videoTargets.status, 'skipped'), or(...ofVideos)))
      : [];
  const alsoOf = (t: TargetRow) =>
    siblings
      .filter((x) => (t.runId ? x.runId === t.runId : x.projectId === t.projectId))
      .map((x) => ({ label: channelName(x), status: (x.status === 'published' ? 'published' : 'planned') as 'planned' | 'published' }));
  return rows.map(({ t, runName, runStatus, projectName, projectStatus, frame }) => ({
    id: t.id,
    status: t.status === 'skipped' ? 'skipped' : 'planned',
    caption: t.caption,
    hashtags: t.hashtags,
    plannedAt: t.plannedAt?.toISOString() ?? null,
    run: t.runId ? { id: t.runId, name: runName ?? 'Video', status: runStatus ?? '', frame: frame ?? null } : null,
    project: t.projectId && !t.runId ? { id: t.projectId, name: projectName ?? 'Draft' } : null,
    failed: !t.runId && projectStatus === 'failed',
    alsoOn: alsoOf(t),
  }));
}

/** Our channels by id as the duplicate warning names them. */
async function dupChannels(ids: string[]): Promise<Map<string, DupChannel>> {
  const list = [...new Set(ids.filter((x) => UUID.test(x)))];
  if (!list.length) return new Map();
  const rows = await db.select({ id: channels.id, platform: channels.platform, handle: channels.handle }).from(channels).where(inArray(channels.id, list));
  return new Map(rows.map((r) => [r.id, { id: r.id, platform: r.platform as Platform, label: r.handle }]));
}

/**
 * Tagging these videos for these channels (Tag channels asks first, with
 * dryRun): the ones already tagged or posted on another of our channels on the
 * same platform, with the warning to show. Nothing is changed.
 */
export async function duplicatesFor(brandId: string, runIds: string[], add: string[]): Promise<{ runId: string; text: string }[]> {
  const ids = runIds.filter((x) => UUID.test(x));
  const adding = await dupChannels(await ownChannelIds(brandId, add));
  if (!ids.length || !adding.size) return [];
  const tags = await db
    .select({ runId: videoTargets.runId, channelId: videoTargets.channelId, status: videoTargets.status })
    .from(videoTargets)
    .where(and(eq(videoTargets.brandId, brandId), inArray(videoTargets.runId, ids)));
  const known = await dupChannels(tags.map((t) => t.channelId));
  const out: { runId: string; text: string }[] = [];
  for (const runId of ids) {
    const existing = tags.filter((t) => t.runId === runId && known.has(t.channelId)).map((t) => ({ channel: known.get(t.channelId)!, status: t.status }));
    for (const w of duplicateWarnings([...adding.values()], existing)) out.push({ runId, text: duplicateText(w) });
  }
  return out;
}

/** One tag on the posting calendar (/channels/calendar). */
export interface CalendarItem {
  id: string;
  channelId: string;
  status: TargetStatus;
  plannedAt: string | null;
  caption: string | null;
  hashtags: string | null;
  /** The video: its run once made (name, status, first frame), else its project. */
  run: { id: string; name: string; status: string; frame: string | null } | null;
  project: { id: string; name: string } | null;
  post: { url: string; views: number | null } | null;
}

/**
 * The calendar's tags on these channels: those planned in [from, to) (any
 * status, so posted and skipped ones show where they were planned), and the
 * ones still to post with no time yet (`unscheduled`).
 */
export async function calendarItems(channelIds: string[], from: Date, to: Date): Promise<{ items: CalendarItem[]; unscheduled: CalendarItem[] }> {
  const ids = channelIds.filter((x) => UUID.test(x));
  if (!ids.length) return { items: [], unscheduled: [] };
  const rows = await db
    .select({
      t: videoTargets,
      runName: runs.name,
      runStatus: runs.status,
      projectName: socialProjects.name,
      url: channelVideos.url,
      views: channelVideos.views,
      frame: sql<string | null>`(select s.frame_url from segments s where s.run_id = ${videoTargets.runId} and s.index = 0 limit 1)`,
    })
    .from(videoTargets)
    .leftJoin(runs, eq(runs.id, videoTargets.runId))
    .leftJoin(socialProjects, eq(socialProjects.id, videoTargets.projectId))
    .leftJoin(channelVideos, eq(channelVideos.id, videoTargets.channelVideoId))
    .where(
      and(
        inArray(videoTargets.channelId, ids),
        or(
          and(sql`${videoTargets.plannedAt} >= ${from.toISOString()}`, sql`${videoTargets.plannedAt} < ${to.toISOString()}`),
          and(isNull(videoTargets.plannedAt), eq(videoTargets.status, 'planned')),
        ),
      ),
    )
    .orderBy(sql`${videoTargets.plannedAt} asc nulls last`, asc(videoTargets.createdAt))
    .limit(2000);
  const all: CalendarItem[] = rows.map(({ t, runName, runStatus, projectName, url, views, frame }) => ({
    id: t.id,
    channelId: t.channelId,
    status: t.status,
    plannedAt: t.plannedAt?.toISOString() ?? null,
    caption: t.caption,
    hashtags: t.hashtags,
    run: t.runId ? { id: t.runId, name: runName ?? 'Video', status: runStatus ?? '', frame: frame ?? null } : null,
    project: t.projectId && !t.runId ? { id: t.projectId, name: projectName ?? 'Draft' } : null,
    post: url ? { url, views: views ?? null } : null,
  }));
  return { items: all.filter((i) => i.plannedAt), unscheduled: all.filter((i) => !i.plannedAt) };
}

/**
 * Our channels on the calendar for this viewer: every one for the owner, the
 * ones they manage for a member; in the order they were added, each with its
 * place among all of ours (its colour stays the same whoever looks and whatever is filtered).
 */
export async function calendarChannels(brandId: string, viewer: Viewer) {
  const rows = await db
    .select({ id: channels.id, platform: channels.platform, handle: channels.handle, name: channels.name })
    .from(channels)
    .where(and(eq(channels.brandId, brandId), eq(channels.kind, 'own')))
    .orderBy(asc(channels.createdAt), asc(channels.id));
  const managed = await managedOf(viewer);
  const all = rows.map((r, i) => ({ ...r, platform: r.platform as Platform, managed: managed.includes(r.id), colour: i }));
  return seesAll(viewer) ? all : all.filter((c) => c.managed);
}
