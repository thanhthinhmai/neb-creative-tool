import type { ScheduleTiming } from '../db/schema';

/**
 * When a schedule runs (pure, used by the server and the page):
 *   times  at clock times ("08:00", "20:00") on some days of the week (none = every day),
 *          in a time zone (the computer's by default)
 *   every  every N hours (1–24) after the last run
 * scripts/check-schedules.ts checks it.
 */

export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** The wall clock in `tz` at instant `d`. */
function wall(d: Date, tz: string): { y: number; m: number; day: number; h: number; mi: number; wd: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { y: +get('year'), m: +get('month'), day: +get('day'), h: +get('hour') % 24, mi: +get('minute'), wd: DAY_SHORT.indexOf(get('weekday') as (typeof DAY_SHORT)[number]) };
}

/** The instant a wall-clock time in `tz` happens (the earlier one when the clock goes back). */
export function zoned(y: number, m: number, day: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, day, h, mi);
  const offsetAt = (t: number) => {
    const w = wall(new Date(t), tz);
    return Date.UTC(w.y, w.m - 1, w.day, w.h, w.mi) - Math.floor(t / 60_000) * 60_000;
  };
  let t = guess - offsetAt(guess);
  // Across a clock change the offset differs at the answer: settle it once more.
  t = guess - offsetAt(t);
  return new Date(t);
}

/** The instant the day of `d` began in `tz` (local midnight). */
export function startOfDay(d: Date, tz: string): Date {
  const w = wall(d, tz);
  return zoned(w.y, w.m, w.day, 0, 0, tz);
}

export function validTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The timing as given by a person or a script → a clean one; throws with a message for the person. */
export function cleanTiming(raw: unknown, fallbackTz: string): ScheduleTiming {
  const r = (raw ?? {}) as Record<string, unknown>;
  const tz = typeof r.tz === 'string' && r.tz && validTz(r.tz) ? r.tz : fallbackTz;
  if (r.mode === 'every') {
    const h = Number(r.everyHours);
    if (!Number.isInteger(h) || h < 1 || h > 24) throw new Error('Every how many hours: a whole number from 1 to 24.');
    return { mode: 'every', everyHours: h, tz };
  }
  if (r.mode !== 'times') throw new Error('Pick when it runs: at set times, or every few hours.');
  const times = [...new Set((Array.isArray(r.times) ? r.times : []).map((x) => String(x).trim()))].filter(Boolean);
  if (!times.length) throw new Error('Add at least one time, like 08:00.');
  const bad = times.find((x) => !TIME.test(x));
  if (bad) throw new Error(`"${bad}" is not a time: write it as HH:MM, like 08:00 or 20:30.`);
  if (times.length > 12) throw new Error('At most 12 times a day.');
  const days = [...new Set((Array.isArray(r.days) ? r.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  return { mode: 'times', times: times.sort(), days: days.length === 7 ? [] : days, tz };
}

/**
 * The next time after `from`. For "every N hours", `last` is the last run (none: N hours from `from`).
 */
export function nextRun(t: ScheduleTiming, from: Date, last?: Date | null): Date {
  if (t.mode === 'every') {
    const step = (t.everyHours ?? 24) * 3_600_000;
    const base = last ? last.getTime() + step : from.getTime() + step;
    return new Date(Math.max(base, from.getTime() + 60_000));
  }
  const times = (t.times ?? []).map((x) => x.split(':').map(Number) as [number, number]);
  const days = t.days ?? [];
  const w = wall(from, t.tz);
  for (let add = 0; add <= 8; add++) {
    // The calendar day `add` days after today's wall date (UTC arithmetic on the date only).
    const d = new Date(Date.UTC(w.y, w.m - 1, w.day + add));
    const wd = d.getUTCDay();
    if (days.length && !days.includes(wd)) continue;
    for (const [h, mi] of times) {
      const at = zoned(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, mi, t.tz);
      if (at.getTime() > from.getTime()) return at;
    }
  }
  // No day picked can come (cannot happen with a clean timing): a week on.
  return new Date(from.getTime() + 7 * 86_400_000);
}

/** "Every day at 08:00, 20:00" · "Mon, Wed, Fri at 08:00" · "Every 6 hours". */
export function describeTiming(t: ScheduleTiming): string {
  if (t.mode === 'every') return t.everyHours === 1 ? 'Every hour' : `Every ${t.everyHours} hours`;
  const days = t.days ?? [];
  const on = !days.length ? 'Every day' : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d)) ? 'Weekdays' : days.map((d) => DAY_SHORT[d]).join(', ');
  return `${on} at ${(t.times ?? []).join(', ')}`;
}

/**
 * Its first time from `from`; from the end of a pause, "every N hours" starts right then.
 */
export function firstRun(t: ScheduleTiming, from: Date, pausedUntil: Date | null): Date {
  if (pausedUntil && pausedUntil > from) return t.mode === 'every' ? new Date(pausedUntil.getTime() + 60_000) : nextRun(t, new Date(pausedUntil.getTime() - 1));
  return nextRun(t, from);
}

/** "2027-01-02" (the day it comes back, at midnight in its time zone), an ISO time, or null (not paused). */
export function cleanPause(x: unknown, tz: string, now = new Date()): Date | null {
  if (x === null || x === '' || x === undefined) return null;
  const str = String(x);
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  const at = d ? zoned(+d[1], +d[2], +d[3], 0, 0, tz) : new Date(str);
  if (Number.isNaN(at.getTime())) throw new Error('Paused until: pick a day.');
  if (at <= now) throw new Error('Paused until: pick a day after today.');
  if (at.getTime() - now.getTime() > 366 * 86_400_000) throw new Error('Paused until: at most a year ahead. Turn it off instead.');
  return at;
}
