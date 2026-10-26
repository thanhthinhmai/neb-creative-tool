import os from 'node:os';
import { eq, gt, lt } from 'drizzle-orm';
import { db } from '../db';
import { workers } from '../db/schema';

/**
 * Worker heartbeats. A run sits at "queued" for ever when no worker is
 * running, and nothing said so; every worker now writes its row every few
 * seconds and the app reads who is alive (GET /api/system).
 */

const BEAT_MS = 5000;
/** A worker silent this long is gone (killed, crashed, laptop asleep). */
export const WORKER_STALE_MS = 30_000;

const id = `${os.hostname()}:${process.pid}`;
let busy: string | null = null;
let timer: NodeJS.Timeout | null = null;

async function write(role: string): Promise<void> {
  const now = new Date();
  await db
    .insert(workers)
    .values({ id, role, beatAt: now, busyWith: busy })
    .onConflictDoUpdate({ target: workers.id, set: { beatAt: now, busyWith: busy } });
}

export function startHeartbeat(role: string): void {
  void write(role).catch(() => {});
  // Old rows of workers that died without saying so.
  void db.delete(workers).where(lt(workers.beatAt, new Date(Date.now() - 24 * 3600_000))).catch(() => {});
  timer = setInterval(() => void write(role).catch(() => {}), BEAT_MS);
  timer.unref();
}

/** What the worker is on, shown while it works ("run <id>"); null when idle. */
export function setBusy(what: string | null, role: string): void {
  busy = what;
  void write(role).catch(() => {});
}

export async function stopHeartbeat(): Promise<void> {
  if (timer) clearInterval(timer);
  await db.delete(workers).where(eq(workers.id, id)).catch(() => {});
}

export async function liveWorkers(): Promise<{ id: string; role: string; busyWith: string | null; beatAt: Date }[]> {
  return db
    .select({ id: workers.id, role: workers.role, busyWith: workers.busyWith, beatAt: workers.beatAt })
    .from(workers)
    .where(gt(workers.beatAt, new Date(Date.now() - WORKER_STALE_MS)));
}
