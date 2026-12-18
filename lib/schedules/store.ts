import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import { scheduleRuns, schedules, socialTemplates, type ScheduleKind } from '../db/schema';
import { listChannels } from '../channels/store';
import { channelName } from '../channels/format';
import { listProducts } from '../products/store';
import { listTerms } from '../trends/store';
import { cleanConfig, SCHEDULE_KINDS } from './types';
import { cleanPause, cleanTiming, describeTiming, firstRun, nextRun } from './when';
import { isRunning } from './run';
import { ScheduleError } from './errors';

/** The schedules of /schedules: read, add, change, remove. */

/** The computer's time zone: what a new schedule's times are in unless told otherwise. */
export const defaultTz = () => process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export async function hasScanSchedule(brandId: string): Promise<boolean> {
  const [s] = await db
    .select({ id: schedules.id })
    .from(schedules)
    .where(and(eq(schedules.brandId, brandId), eq(schedules.kind, 'scan'), eq(schedules.enabled, true)))
    .limit(1);
  return Boolean(s);
}

/** Is an enabled scan schedule searching the Trends keywords? Then the built-in daily search stops. */
export async function hasTermSchedule(brandId: string): Promise<boolean> {
  const [s] = await db
    .select({ id: schedules.id })
    .from(schedules)
    .where(and(eq(schedules.brandId, brandId), eq(schedules.kind, 'scan'), eq(schedules.enabled, true), sql`(${schedules.config}->>'terms')::boolean is true`))
    .limit(1);
  return Boolean(s);
}

export { ScheduleError };

/** Each schedule with how its time reads, its next time and its last runs (newest first). */
export async function listSchedules(brandId: string) {
  const rows = await db.select().from(schedules).where(eq(schedules.brandId, brandId)).orderBy(schedules.createdAt);
  const runs = rows.length
    ? await db
        .select()
        .from(scheduleRuns)
        .where(inArray(scheduleRuns.scheduleId, rows.map((r) => r.id)))
        .orderBy(desc(scheduleRuns.startedAt))
        .limit(rows.length * 20)
    : [];
  return rows.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    enabled: s.enabled,
    timing: s.timing,
    when: describeTiming(s.timing),
    config: s.config,
    nextRunAt: s.enabled ? (s.nextRunAt?.toISOString() ?? null) : null,
    lastRunAt: s.lastRunAt?.toISOString() ?? null,
    pausedUntil: s.pausedUntil && s.pausedUntil > new Date() ? s.pausedUntil.toISOString() : null,
    running: isRunning(s.id),
    runs: runs
      .filter((r) => r.scheduleId === s.id)
      .slice(0, 10)
      .map((r) => ({ id: r.id, trigger: r.trigger, status: r.status, message: r.message, batchId: r.batchId, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null })),
    createdAt: s.createdAt.toISOString(),
  }));
}

/** What a schedule can pick from: the brand's templates, channels and product library. */
export async function scheduleChoices(brandId: string) {
  const templates = await db.select({ id: socialTemplates.id, name: socialTemplates.name }).from(socialTemplates).where(eq(socialTemplates.brandId, brandId)).orderBy(socialTemplates.name);
  const chans = await listChannels(brandId);
  return {
    templates,
    channels: chans.map((c) => ({ id: c.id, platform: c.platform, kind: c.kind, label: channelName(c) })),
    library: (await listProducts(brandId)).map((p) => ({ id: p.id, productName: p.productName, link: p.link, tags: p.tags })),
    /** Trends keywords a clone schedule can take from. */
    terms: (await listTerms(brandId)).map((t) => ({ id: t.id, term: t.term })),
    tz: defaultTz(),
  };
}

interface Input {
  name?: unknown;
  kind?: unknown;
  enabled?: unknown;
  timing?: unknown;
  config?: unknown;
  pausedUntil?: unknown;
}


function cleanName(x: unknown): string {
  const name = String(x ?? '').trim().slice(0, 120);
  if (!name) throw new ScheduleError(400, 'Name the schedule.');
  return name;
}

function wrap<T>(f: () => T): T {
  try {
    return f();
  } catch (err) {
    throw err instanceof ScheduleError ? err : new ScheduleError(400, err instanceof Error ? err.message : String(err));
  }
}

export async function createSchedule(brandId: string, input: Input, createdBy: string | null) {
  const kind = SCHEDULE_KINDS.find((k) => k === input.kind);
  if (!kind) throw new ScheduleError(400, 'Pick what it does: scan channels, a batch from a template, or clone new outliers.');
  const name = cleanName(input.name);
  const timing = wrap(() => cleanTiming(input.timing, defaultTz()));
  const config = wrap(() => cleanConfig(kind as ScheduleKind, input.config));
  const enabled = input.enabled !== false;
  const now = new Date();
  const [row] = await db
    .insert(schedules)
    .values({ brandId, name, kind, enabled, timing, config: config as unknown as Record<string, unknown>, nextRunAt: nextRun(timing, now), createdBy })
    .returning({ id: schedules.id });
  return row.id;
}

export async function updateSchedule(brandId: string, id: string, input: Input) {
  const [s] = await db.select().from(schedules).where(and(eq(schedules.id, id), eq(schedules.brandId, brandId)));
  if (!s) throw new ScheduleError(404, 'That schedule is gone — reload the page.');
  const set: Partial<typeof schedules.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) set.name = cleanName(input.name);
  if (input.config !== undefined) set.config = wrap(() => cleanConfig(s.kind, input.config)) as unknown as Record<string, unknown>;
  const timing = input.timing !== undefined ? wrap(() => cleanTiming(input.timing, s.timing.tz || defaultTz())) : s.timing;
  if (input.timing !== undefined) set.timing = timing;
  const enabled = input.enabled !== undefined ? input.enabled === true : s.enabled;
  set.enabled = enabled;
  const now = new Date();
  let paused = s.pausedUntil && s.pausedUntil > now ? s.pausedUntil : null;
  if (input.pausedUntil !== undefined) {
    paused = wrap(() => cleanPause(input.pausedUntil, timing.tz, now));
    set.pausedUntil = paused;
  }
  // A new time, a pause or its end, or turned back on: the next time counts from now, or
  // from the end of the pause (a time missed while off is not made late).
  if (input.timing !== undefined || input.pausedUntil !== undefined || (enabled && !s.enabled)) set.nextRunAt = firstRun(timing, now, paused);
  await db.update(schedules).set(set).where(eq(schedules.id, id));
}

/** A copy to change: off, its name "(copy)", starting its turn and its outliers afresh. */
export async function duplicateSchedule(brandId: string, id: string, createdBy: string | null): Promise<string> {
  const s = await getSchedule(brandId, id);
  if (!s) throw new ScheduleError(404, 'That schedule is gone — reload the page.');
  const [row] = await db
    .insert(schedules)
    .values({ brandId, name: `${s.name} (copy)`.slice(0, 120), kind: s.kind, enabled: false, timing: s.timing, config: s.config, nextRunAt: nextRun(s.timing, new Date()), createdBy })
    .returning({ id: schedules.id });
  return row.id;
}

export async function deleteSchedule(brandId: string, id: string) {
  const gone = await db.delete(schedules).where(and(eq(schedules.id, id), eq(schedules.brandId, brandId))).returning({ id: schedules.id });
  if (!gone.length) throw new ScheduleError(404, 'That schedule is gone — reload the page.');
}

export async function getSchedule(brandId: string, id: string) {
  const [s] = await db.select().from(schedules).where(and(eq(schedules.id, id), eq(schedules.brandId, brandId)));
  return s ?? null;
}
