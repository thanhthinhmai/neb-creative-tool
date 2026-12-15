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

/** Every user who could manage a channel (not disabled), for the owner's picker. */
export async function managerChoices(): Promise<{ id: string; username: string; role: 'owner' | 'member' }[]> {
  return db.select({ id: appUsers.id, username: appUsers.username, role: appUsers.role }).from(appUsers).where(eq(appUsers.disabled, false)).orderBy(appUsers.username);
}
