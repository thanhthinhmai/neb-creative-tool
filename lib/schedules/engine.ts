import { and, eq, isNotNull, lte } from 'drizzle-orm';
import { db } from '../db';
import { scheduleRuns, schedules } from '../db/schema';
import { firstRun, nextRun } from './when';
import { runSchedule } from './run';

/**
 * The clock of /schedules (started by instrumentation.ts in the app server):
 * once a minute, every schedule whose time has come is claimed (its next time
 * moved on first, so two processes never run it twice) and run.
 *
 * Late (the app was off at its time): a scan still runs once; a batch or a
 * clone more than LATE_MS late is skipped and the run says so, so nothing is
 * paid for at an hour no one chose. SCHEDULES=off turns the clock off. A paused schedule waits for the end of its pause.
 */

const EVERY_MS = 60_000;
const LATE_MS = 2 * 3_600_000;
const MISSED_MS = 10 * 60_000;

let started = false;
let ticking = false;

export async function tick(now = new Date()): Promise<void> {
  if (ticking || process.env.SCHEDULES === 'off') return;
  ticking = true;
  try {
    const due = await db.select().from(schedules).where(and(eq(schedules.enabled, true), isNotNull(schedules.nextRunAt), lte(schedules.nextRunAt, now)));
    for (const s of due) {
      const was = s.nextRunAt!;
      if (s.pausedUntil && s.pausedUntil > now) {
        // Paused (set by an older version, or by hand): its next time is after the pause.
        await db.update(schedules).set({ nextRunAt: firstRun(s.timing, now, s.pausedUntil) }).where(and(eq(schedules.id, s.id), eq(schedules.nextRunAt, was)));
        continue;
      }
      const next = nextRun(s.timing, now, now);
      const [claimed] = await db
        .update(schedules)
        .set({ nextRunAt: next, lastRunAt: now, updatedAt: now })
        .where(and(eq(schedules.id, s.id), eq(schedules.nextRunAt, was)))
        .returning({ id: schedules.id });
      if (!claimed) continue;
      const late = now.getTime() - was.getTime();
      const skip =
        late > LATE_MS && s.kind !== 'scan'
          ? `Missed at ${was.toLocaleString('en-GB', { timeZone: s.timing.tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}: the app was not running. Not made late, so nothing is paid for at an hour no one chose.`
          : undefined;
      await runSchedule(s.id, late > MISSED_MS ? 'missed' : 'clock', { skip });
    }
  } catch {
    /* no database yet: the next minute tries again */
  } finally {
    ticking = false;
  }
}

export function startScheduleEngine(): void {
  if (started) return;
  started = true;
  // Runs left "running" by a restart cannot finish now: say so.
  void db
    .update(scheduleRuns)
    .set({ status: 'failed', message: 'The app stopped while this was running.', finishedAt: new Date() })
    .where(eq(scheduleRuns.status, 'running'))
    .catch(() => {});
  setTimeout(() => void tick(), 30_000).unref?.();
  setInterval(() => void tick(), EVERY_MS).unref?.();
}
