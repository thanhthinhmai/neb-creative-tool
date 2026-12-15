import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { db } from '../db';
import { appUsers, channelManagers, channels } from '../db/schema';
import type { SessionUser } from '../auth/session';
import { channelVisible, seesAll, type Viewer } from './rules';

/**
 * Who sees what (the owner's rule, 2026-12-15): a member sees in the library
 * the videos they made and those tagged to the channels they manage; on
 * /channels, our channels they manage and every competitor. The owner sees
 * everything and alone sets the managers. Pure parts: ./rules.ts.
 */

export const viewerOf = (user: SessionUser | null): Viewer => (user ? { id: user.id, role: user.role } : null);

/** The channels this person manages (channel_managers). */
export async function managedChannelIds(userId: string): Promise<string[]> {
  const rows = await db.select({ id: channelManagers.channelId }).from(channelManagers).where(eq(channelManagers.userId, userId));
  return rows.map((r) => r.id);
}

/** The managed ids of a viewer, or [] for the owner (who needs none). */
export async function managedOf(viewer: Viewer): Promise<string[]> {
  return viewer ? managedChannelIds(viewer.id) : [];
}

/**
 * SQL that keeps the runs (alias `r`) this viewer may see: everything for the
 * owner; for a member, theirs and those tagged to a channel they manage.
 */
export function visibleRunSql(viewer: Viewer, alias = 'r'): SQL {
  if (seesAll(viewer)) return sql`true`;
  const r = sql.raw(alias);
  return sql`(${r}.created_by = ${viewer!.id} or exists (
    select 1 from video_targets vt join channel_managers cm on cm.channel_id = vt.channel_id
    where vt.run_id = ${r}.id and cm.user_id = ${viewer!.id}))`;
}

/** The same for Social projects not made into a run yet (drafts, alias `sp`): tags sit on the project. */
export function visibleProjectSql(viewer: Viewer, alias = 'sp'): SQL {
  if (seesAll(viewer)) return sql`true`;
  const p = sql.raw(alias);
  return sql`(${p}.created_by = ${viewer!.id} or exists (
    select 1 from video_targets vt join channel_managers cm on cm.channel_id = vt.channel_id
    where vt.project_id = ${p}.id and cm.user_id = ${viewer!.id}))`;
}

/** Can this viewer see this run? (One query; for routes that act on one video.) */
export async function runVisible(viewer: Viewer, runId: string): Promise<boolean> {
  if (seesAll(viewer)) return true;
  const res = await db.execute(sql`select 1 as ok from runs r where r.id = ${runId} and ${visibleRunSql(viewer)} limit 1`);
  const rows = (res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[]);
  return rows.length > 0;
}

/** Can this viewer see this Social project (a draft, or the project of a run)? */
export async function projectVisible(viewer: Viewer, projectId: string): Promise<boolean> {
  if (seesAll(viewer)) return true;
  const res = await db.execute(sql`select 1 as ok from social_projects sp where sp.id = ${projectId} and ${visibleProjectSql(viewer)} limit 1`);
  const rows = (res as { rows?: unknown[] }).rows ?? (res as unknown as unknown[]);
  return rows.length > 0;
}

/**
 * Can this viewer open this Social project (its /social page, its API)? Its
 * own rule (theirs, or tagged on the project), or — once it is a run — the run's
 * (tags added on the run later sit on the run only).
 */
export async function socialVisible(viewer: Viewer, p: { id: string; runId: string | null }): Promise<boolean> {
  if (seesAll(viewer)) return true;
  if (await projectVisible(viewer, p.id)) return true;
  return p.runId ? runVisible(viewer, p.runId) : false;
}

/** The ids among these runs that this viewer may see (all of them for the owner). */
export async function visibleRunIds(viewer: Viewer, ids: string[]): Promise<string[]> {
  const list = [...new Set(ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x)))];
  if (seesAll(viewer) || !list.length) return list;
  const res = await db.execute(sql`select r.id from runs r where r.id in (${sql.join(list.map((x) => sql`${x}`), sql`, `)}) and ${visibleRunSql(viewer)}`);
  const rows = ((res as unknown as { rows?: { id: string }[] }).rows ?? (res as unknown as { id: string }[])).map((r) => String(r.id));
  return list.filter((x) => rows.includes(x));
}

/**
 * Can this viewer open an Edit video project? One made from a library video
 * follows that video's rule (or is theirs); an upload with no video behind it
 * stays as it was (everyone signed in).
 */
export async function editVisible(viewer: Viewer, e: { runId: string | null; createdBy: string | null }): Promise<boolean> {
  if (seesAll(viewer) || !e.runId) return true;
  if (e.createdBy && e.createdBy === viewer!.id) return true;
  return runVisible(viewer, e.runId);
}

/** A channel of the brand that this viewer may see, or null (as if it were not there). */
export async function visibleChannel(brandId: string, id: string, viewer: Viewer) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [c] = await db.select().from(channels).where(and(eq(channels.id, id), eq(channels.brandId, brandId)));
  if (!c) return null;
  if (seesAll(viewer)) return c;
  return channelVisible(viewer, c, await managedOf(viewer)) ? c : null;
}

/** Managers of these channels by channel id, with their user names. */
export async function managersOf(channelIds: string[]): Promise<Map<string, { id: string; username: string }[]>> {
  const out = new Map<string, { id: string; username: string }[]>();
  if (!channelIds.length) return out;
  const rows = await db
    .select({ channelId: channelManagers.channelId, id: appUsers.id, username: appUsers.username })
    .from(channelManagers)
    .innerJoin(appUsers, eq(appUsers.id, channelManagers.userId))
    .where(inArray(channelManagers.channelId, channelIds))
    .orderBy(appUsers.username);
  for (const r of rows) {
    const list = out.get(r.channelId) ?? [];
    list.push({ id: r.id, username: r.username });
    out.set(r.channelId, list);
  }
  return out;
}

/** Replace a channel's managers (owner only: the route checks). Unknown user ids are left out. */
export async function setManagers(channelId: string, userIds: string[]): Promise<{ id: string; username: string }[]> {
  const ids = [...new Set(userIds.filter((u) => /^[0-9a-f-]{36}$/i.test(u)))];
  const known = ids.length
    ? await db
        .select({ id: appUsers.id })
        .from(appUsers)
        .where(inArray(appUsers.id, ids))
    : [];
  await db.transaction(async (tx) => {
    await tx.delete(channelManagers).where(eq(channelManagers.channelId, channelId));
    if (known.length) await tx.insert(channelManagers).values(known.map((u) => ({ channelId, userId: u.id })));
  });
  return (await managersOf([channelId])).get(channelId) ?? [];
}

/** The members who could manage a channel (not disabled), for the owner's Managers dialog. Owners are left out: they already see everything. */
export async function managerChoices(): Promise<{ id: string; username: string; role: 'owner' | 'member' }[]> {
  return db
    .select({ id: appUsers.id, username: appUsers.username, role: appUsers.role })
    .from(appUsers)
    .where(and(eq(appUsers.disabled, false), eq(appUsers.role, 'member')))
    .orderBy(appUsers.username);
}

/**
 * The Social projects among these ids this viewer may see (socialVisible in
 * one query: the project's own rule, or its run's). All of them for the owner.
 */
export async function visibleProjectIds(viewer: Viewer, ids: string[]): Promise<string[]> {
  const list = [...new Set(ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x)))];
  if (seesAll(viewer) || !list.length) return list;
  const res = await db.execute(sql`select sp.id from social_projects sp left join runs r on r.id = sp.run_id
    where sp.id in (${sql.join(list.map((x) => sql`${x}`), sql`, `)})
      and (${visibleProjectSql(viewer, 'sp')} or (r.id is not null and ${visibleRunSql(viewer, 'r')}))`);
  const rows = ((res as unknown as { rows?: { id: string }[] }).rows ?? (res as unknown as { id: string }[])).map((r) => String(r.id));
  return list.filter((x) => rows.includes(x));
}

/**
 * Batches and imports (/create/batch, video_batches, alias `b`): a member sees
 * the ones they started, and those with at least one product whose video
 * (its project, or that project's run) they may see. Inside a batch they did
 * not start, they see only those products (batchView), so no link on the page
 * leads to a not-found. The owner sees every batch.
 */
export function visibleBatchSql(viewer: Viewer, alias = 'b'): SQL {
  if (seesAll(viewer)) return sql`true`;
  const b = sql.raw(alias);
  return sql`(${b}.created_by = ${viewer!.id} or exists (
    select 1 from jsonb_array_elements(${b}.items) it
      join social_projects sp on sp.id::text = it->>'projectId'
      left join runs r on r.id = sp.run_id
    where ${visibleProjectSql(viewer, 'sp')} or (r.id is not null and ${visibleRunSql(viewer, 'r')})))`;
}

/** Can this viewer open this batch? (The rule of visibleBatchSql, for one row already read.) */
export async function batchVisible(viewer: Viewer, b: { createdBy: string | null; items: { projectId?: string | null }[] }): Promise<boolean> {
  if (seesAll(viewer)) return true;
  if (b.createdBy && b.createdBy === viewer!.id) return true;
  const ids = b.items.map((i) => i.projectId).filter((x): x is string => Boolean(x));
  return (await visibleProjectIds(viewer, ids)).length > 0;
}
