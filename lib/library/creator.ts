import { eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { appUsers, runs, socialProjects, socialTemplates } from '../db/schema';
import { currentUser } from '../auth/server';
import type { SessionUser } from '../auth/session';

/**
 * Who made what in the library (runs, social projects, templates carry
 * created_by). The owner may delete anything; a member only what they made.
 * Rows from before this was recorded (created_by null) belong to the owner.
 */

/** Record the signed-in user as the maker of a row just created. Never throws. */
export async function stampCreator(kind: 'run' | 'project' | 'template', id: string, user?: SessionUser | null): Promise<void> {
  try {
    const who = user === undefined ? await currentUser() : user;
    if (!who) return;
    const table = kind === 'run' ? runs : kind === 'project' ? socialProjects : socialTemplates;
    await db.update(table).set({ createdBy: who.id }).where(eq(table.id, id));
  } catch {
    /* the record is a convenience: a creation never fails over it */
  }
}

/** Can this user delete (or rename) something made by `createdBy`? */
export function mayChange(user: SessionUser | null, createdBy: string | null | undefined): boolean {
  if (!user) return false;
  if (user.role === 'owner') return true;
  return Boolean(createdBy && createdBy === user.id);
}

export const NOT_YOURS = 'Only the owner, or the person who made it, can change or delete this.';

/** User names by id, for "by …" on cards. */
export async function makerNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const rows = await db.select({ id: appUsers.id, username: appUsers.username }).from(appUsers).where(inArray(appUsers.id, list));
  return new Map(rows.map((r) => [r.id, r.username]));
}
