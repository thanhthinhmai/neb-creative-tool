import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { allHealth } from './health';
import { readJson, writeJson } from './jsonFile';

/**
 * Day-by-day usage per account (Settings › Usage), kept 90 days in
 * usage-daily.json next to the other stores.
 *
 *   jobs     jobs really started on a plan account (Flow, ChatGPT browser,
 *            ChatGPT · direct, Claude · plan). Taken from the starts the
 *            health store keeps for the last 24 hours (lib/accounts/health.ts
 *            noteStart) and merged in whenever the page reads usage — a
 *            watermark per account keeps a start from being counted twice.
 *            `countJob` counts one the moment it starts (a hook in noteStart
 *            makes the count exact even when the page is not opened for a day).
 *   calls    successful requests of an API key (`countKeyCall`, from the key
 *            chain): requests, not jobs — a voice-over is several.
 *   credits  one reading a day per account of what its service last showed:
 *            Flow credits left, ChatGPT · direct and Claude · plan percent
 *            used (from their cached usage — no extra request).
 * Refusals come from the event log (lib/accounts/events.ts), not stored twice.
 */

export interface DayCounts {
  jobs?: number;
  calls?: number;
}

export interface CreditReading {
  /** Flow: credits left (plan + AI). */
  credits?: number | null;
  /** ChatGPT · direct / Claude · plan: percent of the tightest window used. */
  percent?: number | null;
  /** Claude · plan: the 5-hour window. */
  fiveHour?: number | null;
  at: number;
}

interface Store {
  days: Record<string, Record<string, DayCounts>>;
  credits: Record<string, Record<string, CreditReading>>;
  /** Per account: the newest start already counted. */
  last: Record<string, number>;
}

const KEEP_DAYS = 90;
const file = () => path.join(path.dirname(profileDir('flow')), 'usage-daily.json');

/** The local calendar day of a time, "YYYY-MM-DD". */
export function dayOf(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function read(): Store {
  const s = readJson<Partial<Store>>(file(), () => ({}));
  return { days: s.days ?? {}, credits: s.credits ?? {}, last: s.last ?? {} };
}

function write(s: Store): void {
  const cutoff = dayOf(Date.now() - KEEP_DAYS * 86_400_000);
  for (const d of Object.keys(s.days)) if (d < cutoff) delete s.days[d];
  for (const d of Object.keys(s.credits)) if (d < cutoff) delete s.credits[d];
  writeJson(file(), s);
}

function bump(s: Store, id: string, at: number, field: keyof DayCounts): void {
  const day = (s.days[dayOf(at)] ??= {});
  const c = (day[id] ??= {});
  c[field] = (c[field] ?? 0) + 1;
}

/** A job started on a plan account now. Never throws. */
export function countJob(id: string, at = Date.now()): void {
  try {
    const s = read();
    if ((s.last[id] ?? 0) >= at) return;
    bump(s, id, at, 'jobs');
    s.last[id] = at;
    write(s);
  } catch {
    /* a count must not fail a job */
  }
}

/** A successful request of an API key. Never throws. */
export function countKeyCall(id: string, at = Date.now()): void {
  try {
    const s = read();
    bump(s, id, at, 'calls');
    write(s);
  } catch {
    /* a count must not fail a job */
  }
}

/** Merge the starts the health store still holds (last 24 h) that are not counted yet. */
export function syncStarts(): void {
  const s = read();
  let changed = false;
  for (const [id, h] of Object.entries(allHealth())) {
    if (id.startsWith('key:')) continue;
    for (const at of [...(h.starts ?? [])].sort((a, b) => a - b)) {
      if (at <= (s.last[id] ?? 0)) continue;
      bump(s, id, at, 'jobs');
      s.last[id] = at;
      changed = true;
    }
  }
  if (changed) write(s);
}

/** Today's credit reading of an account, kept once a day (the first reading of the day stays). */
export function noteCredits(id: string, reading: Omit<CreditReading, 'at'>, at = Date.now()): void {
  const s = read();
  const day = (s.credits[dayOf(at)] ??= {});
  if (day[id]) return;
  day[id] = { ...reading, at };
  write(s);
}

/** The last `n` local days, oldest first. */
export function lastDays(n: number, now = Date.now()): string[] {
  const out: string[] = [];
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  for (let i = n - 1; i >= 0; i--) out.push(dayOf(d.getTime() - i * 86_400_000));
  return out;
}

export function readUsage(): Store {
  return read();
}
