import { and, eq, inArray, lt } from 'drizzle-orm';
import { db } from '../db';
import { socialProjects } from '../db/schema';

/**
 * Work on a project that outlives the request that started it — analysing a
 * reference, adapting a template — runs in the web process. If that process
 * restarts (a dev reload, a crash), the work is gone but the project still
 * says "analysing" for ever: Try again refused ("already analysing"), delete
 * refused ("still being prepared"), the wizard spun.
 *
 * Each such job is tracked here while it runs. A project that says it is
 * being prepared, that no job in this process is working on, and that has not
 * moved for a while, was interrupted: it is marked failed with a reason, so
 * it can be tried again or deleted.
 */

export const PREPARING = ['downloading', 'analyzing', 'planning', 'adapting'] as const;

/** Not touched for this long while nothing here works on it: interrupted. */
const STALE_MS = 3 * 60_000;

const active = new Set<string>();

/** Run `work` for a project in the background, tracked so a restart is noticed. Never throws. */
export function track(projectId: string, work: () => Promise<unknown>): void {
  active.add(projectId);
  void work()
    .catch(() => {})
    .finally(() => active.delete(projectId));
}

export function isWorking(projectId: string): boolean {
  return active.has(projectId);
}

export const INTERRUPTED = 'Interrupted — the app restarted while this was being prepared. Press Try again, or delete it.';

/**
 * Projects left "being prepared" with nothing working on them, marked failed.
 * `ids` limits it to some projects (a page reading one); all otherwise.
 * Returns how many were marked.
 */
export async function recoverInterrupted(ids?: string[]): Promise<number> {
  const before = new Date(Date.now() - STALE_MS);
  const rows = await db
    .select({ id: socialProjects.id })
    .from(socialProjects)
    .where(
      and(
        inArray(socialProjects.status, [...PREPARING]),
        lt(socialProjects.updatedAt, before),
        ...(ids?.length ? [inArray(socialProjects.id, ids)] : []),
      ),
    );
  const stuck = rows.map((r) => r.id).filter((id) => !active.has(id));
  for (const id of stuck) {
    await db
      .update(socialProjects)
      .set({ status: 'failed', error: INTERRUPTED, updatedAt: new Date() })
      .where(and(eq(socialProjects.id, id), inArray(socialProjects.status, [...PREPARING])));
  }
  return stuck.length;
}

/** True when the project is being prepared right now (not interrupted). */
export function stillPreparing(p: { id: string; status: string; updatedAt: Date }): boolean {
  if (!(PREPARING as readonly string[]).includes(p.status)) return false;
  return active.has(p.id) || Date.now() - p.updatedAt.getTime() < STALE_MS;
}
