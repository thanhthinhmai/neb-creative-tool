import path from 'node:path';
import { and, eq, gte, inArray } from 'drizzle-orm';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';
import { db } from '../db';
import { runs, scheduleRuns, schedules, videoBatches } from '../db/schema';
import type { Limits } from './types';
import { startOfDay } from './when';

/**
 * How much the schedules may make by themselves (/schedules):
 *   each batch or clone schedule  videos a day, videos in 7 days, and holding back while
 *                                 its videos still wait for their frame review (config)
 *   all schedules together        videos a day (schedules-settings.json, the owner sets it)
 * A video counts when a schedule starts it (a product of a batch, an outlier cloned),
 * picked by a person or not. Only runs by the clock or Run now are held back: a person's
 * pick of an outlier is never refused.
 */

export interface ScheduleSettings {
  /** All schedules together: at most this many videos a day (null = no limit). */
  maxPerDay: number | null;
}

const file = () => path.join(path.dirname(profileDir('flow')), 'schedules-settings.json');

export function readScheduleSettings(): ScheduleSettings {
  const s = readJson<Partial<ScheduleSettings>>(file(), () => ({}));
  return { maxPerDay: typeof s.maxPerDay === 'number' && s.maxPerDay > 0 ? s.maxPerDay : null };
}

export function saveScheduleSettings(input: { maxPerDay?: unknown }): ScheduleSettings {
  const v = input.maxPerDay;
  let maxPerDay: number | null = null;
  if (v !== null && v !== undefined && v !== '' && v !== 0) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 500) throw new Error('All schedules, videos a day: a whole number from 1 to 500, or empty for no limit.');
    maxPerDay = n;
  }
  writeJson(file(), { maxPerDay });
  return { maxPerDay };
}

/** Videos started by schedules since `since`: of one schedule, or of all the brand's. */
export async function videosSince(since: Date, where: { scheduleId?: string; brandId?: string }): Promise<number> {
  const rows = await db
    .select({ items: videoBatches.items })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .innerJoin(videoBatches, eq(videoBatches.id, scheduleRuns.batchId))
    .where(
      and(
        gte(scheduleRuns.startedAt, since),
        where.scheduleId ? eq(scheduleRuns.scheduleId, where.scheduleId) : undefined,
        where.brandId ? eq(schedules.brandId, where.brandId) : undefined,
      ),
    );
  return rows.reduce((n, r) => n + (r.items?.length ?? 0), 0);
}

/** Run states before (and at) the frame review: a video still waiting for a person. */
const WAITING = ['draft', 'queued', 'running', 'approved_plan', 'awaiting_frame_review'];

/** This schedule's videos (last 30 days) not past their frame review yet: being prepared, or waiting there. */
export async function videosWaiting(scheduleId: string, now = new Date()): Promise<number> {
  const batches = await db
    .select({ id: videoBatches.id, items: videoBatches.items, status: videoBatches.status })
    .from(scheduleRuns)
    .innerJoin(videoBatches, eq(videoBatches.id, scheduleRuns.batchId))
    .where(and(eq(scheduleRuns.scheduleId, scheduleId), gte(scheduleRuns.startedAt, new Date(now.getTime() - 30 * 86_400_000))));
  if (!batches.length) return 0;
  // Not made yet: queued or being prepared in a batch still going.
  const preparing = batches.filter((b) => b.status === 'running').reduce((n, b) => n + b.items.filter((i) => i.status === 'queued' || i.status === 'preparing').length, 0);
  const waiting = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(inArray(runs.batchId, batches.map((b) => b.id)), inArray(runs.status, WAITING)));
  return preparing + waiting.length;
}

/**
 * How many of `want` videos this run may start now, or why none. Pure on the counts:
 * scripts/check-schedules.ts checks it.
 */
export function allowance(
  want: number,
  l: Limits,
  used: { day: number; week: number; waiting: number; allDay: number },
  allMaxPerDay: number | null,
): { n: number; why: string | null } {
  if (l.maxWaiting != null && used.waiting >= l.maxWaiting)
    return { n: 0, why: `${used.waiting} of its videos ${used.waiting === 1 ? 'still waits' : 'still wait'} for the frame review (it holds back at ${l.maxWaiting}). Review them on Videos, then it goes on.` };
  const room = [
    { left: l.maxPerDay == null ? Infinity : l.maxPerDay - used.day, why: `its cap of ${l.maxPerDay} videos a day is reached` },
    { left: l.maxPerWeek == null ? Infinity : l.maxPerWeek - used.week, why: `its cap of ${l.maxPerWeek} videos in 7 days is reached` },
    { left: allMaxPerDay == null ? Infinity : allMaxPerDay - used.allDay, why: `the cap of ${allMaxPerDay} videos a day for all schedules is reached` },
  ];
  const tight = room.reduce((a, b) => (b.left < a.left ? b : a));
  const n = Math.max(0, Math.min(want, tight.left));
  return { n, why: n < want ? tight.why : null };
}

/** The allowance of one schedule now. */
export async function allowanceNow(s: { id: string; brandId: string; timing: { tz: string } }, want: number, l: Limits, now = new Date()) {
  const [day, week, waiting, allDay] = await Promise.all([
    videosSince(startOfDay(now, s.timing.tz), { scheduleId: s.id }),
    videosSince(new Date(now.getTime() - 7 * 86_400_000), { scheduleId: s.id }),
    l.maxWaiting != null ? videosWaiting(s.id, now) : Promise.resolve(0),
    videosSince(startOfDay(now, s.timing.tz), { brandId: s.brandId }),
  ]);
  return allowance(want, l, { day, week, waiting, allDay }, readScheduleSettings().maxPerDay);
}
