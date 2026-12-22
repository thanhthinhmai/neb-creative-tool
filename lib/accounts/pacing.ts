import { readdirSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { readJson, writeJson } from './jsonFile';
import { accountService } from './service';

/**
 * Pacing: how fast one account may take jobs. Providers ban accounts for how
 * they are used far more than for the IP they come from — a burst of clips
 * from one account at all hours looks like a bot. Per kind of account: the
 * least time between two jobs, and the most jobs in an hour and in a day.
 * 0 = no limit. API keys are not paced (billed per use, made for this).
 *
 * The starts themselves are kept with the account's health
 * (lib/accounts/health.ts, noteStart); an account at its pace is left out
 * like a resting one, and jobs wait for it (orderOrWait).
 */

export interface Pace {
  /** Seconds between two jobs on one account. */
  gapS: number;
  perHour: number;
  perDay: number;
}

export const PACED_KINDS = ['browser:flow', 'browser:chatgpt', 'browser:grok', 'codex', 'claude'] as const;
export type PacedKind = (typeof PACED_KINDS)[number];

export const PACE_NAMES: Record<PacedKind, string> = {
  'browser:flow': 'Google Flow',
  'browser:chatgpt': 'ChatGPT · browser',
  'browser:grok': 'Grok · browser',
  codex: 'ChatGPT · direct',
  claude: 'Claude · plan',
};

export const DEFAULT_PACE: Record<PacedKind, Pace> = {
  // Owner's choice (2026-12-02): Flow and Codex only keep a short gap, no hour/day caps.
  'browser:flow': { gapS: 10, perHour: 0, perDay: 0 },
  'browser:chatgpt': { gapS: 30, perHour: 25, perDay: 150 },
  // A clip takes a minute or two to make; a person would not start more than this.
  'browser:grok': { gapS: 30, perHour: 20, perDay: 100 },
  codex: { gapS: 5, perHour: 0, perDay: 0 },
  claude: { gapS: 0, perHour: 0, perDay: 0 },
};

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const file = () => path.join(path.dirname(profileDir('flow')), 'account-settings.json');

/** account-settings.json: pacing, warm-up and the order accounts are tried (lib/accounts/priority.ts). */
export interface Settings {
  pacing?: Partial<Record<PacedKind, Partial<Pace>>>;
  /** Warm-up on/off per kind (missing: DEFAULT_WARMUP). */
  warmup?: Partial<Record<PacedKind, boolean>>;
  /** When each account was first seen; warmed: never slowed (accounts there before warm-up existed). */
  accounts?: Record<string, { firstSeen: number; warmed?: boolean }>;
  /** Set once the accounts present when warm-up came in were marked warmed. */
  warmupInit?: number;
  priority?: Partial<Record<PacedKind, { mode: 'auto' | 'manual'; order: string[] }>>;
  /** Jobs at the same time (lib/accounts/atOnce.ts). */
  atOnce?: Partial<Record<'flowSlots' | 'runVideos' | 'workerJobs' | 'workerRuns' | 'apiClips' | 'apiImages', number>>;
}

export function readSettings(): Settings {
  return readJson<Settings>(file(), () => ({}));
}

export function writeSettings(s: Settings): void {
  writeJson(file(), s);
}

const clean = (n: unknown) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n)) : 0);

/** The pace of every kind: saved values over the defaults. */
export function paceSettings(): Record<PacedKind, Pace> {
  const saved = readJson<Settings>(file(), () => ({})).pacing ?? {};
  return Object.fromEntries(PACED_KINDS.map((k) => [k, { ...DEFAULT_PACE[k], ...(saved[k] ?? {}) }])) as Record<PacedKind, Pace>;
}

export function savePace(kind: PacedKind, pace: Partial<Pace>): void {
  const all = readSettings();
  const now = paceSettings()[kind];
  all.pacing = {
    ...(all.pacing ?? {}),
    [kind]: {
      gapS: pace.gapS === undefined ? now.gapS : clean(pace.gapS),
      perHour: pace.perHour === undefined ? now.perHour : clean(pace.perHour),
      perDay: pace.perDay === undefined ? now.perDay : clean(pace.perDay),
    },
  };
  writeJson(file(), all);
}

// ── Warm-up ───────────────────────────────────────────────────────────────
// A new account starts slow: day 1 at 30% of its kind's caps (and twice the
// gap), day 2 at 50%, day 3 at 70%, full pace from day 4. An account with no
// history that suddenly runs at full speed is what a farm of new accounts
// looks like. Accounts already there when warm-up came in are not slowed.
// Off by default since 2026-12-02 (owner's choice: a re-signed account was cut
// to 18/hour and failed a whole import batch); it can still be switched on per kind.

export const DEFAULT_WARMUP: Record<PacedKind, boolean> = { 'browser:flow': false, 'browser:chatgpt': false, 'browser:grok': false, codex: false, claude: false };
const WARMUP_STEPS = [0.3, 0.5, 0.7];

export function warmupSettings(): Record<PacedKind, boolean> {
  const saved = readSettings().warmup ?? {};
  return Object.fromEntries(PACED_KINDS.map((k) => [k, saved[k] ?? DEFAULT_WARMUP[k]])) as Record<PacedKind, boolean>;
}

export function saveWarmup(kind: PacedKind, on: boolean): void {
  const all = readSettings();
  all.warmup = { ...(all.warmup ?? {}), [kind]: on };
  writeSettings(all);
}

/** The accounts on this computer now (read from the stores folder, no imports), for the one-time "already warmed" mark. */
function presentAccounts(): string[] {
  const root = path.dirname(file());
  const ids = new Set<string>();
  try {
    Object.keys(readJson<Record<string, unknown>>(path.join(root, 'account-health.json'), () => ({}))).forEach((id) => ids.add(id));
  } catch {
    /* unreadable: the others still count */
  }
  try {
    Object.keys(readJson<Record<string, unknown>>(path.join(root, 'accounts.json'), () => ({}))).forEach((acc) => ids.add(`browser:${acc}`));
  } catch {
    /* ditto */
  }
  ['flow', 'chatgpt', 'meta', 'grok'].forEach((x) => ids.add(`browser:${x}`));
  try {
    for (const n of readdirSync(root)) {
      const c = /^codex-auth(?:-(\d+))?\.json$/.exec(n);
      if (c) ids.add(`codex:${c[1] ?? 1}`);
      const l = /^claude-code(?:-(\d+))?$/.exec(n);
      if (l) ids.add(`claude:${l[1] ?? 1}`);
    }
  } catch {
    /* no folder yet */
  }
  return [...ids].filter((id) => PACED_KINDS.includes(accountService(id) as PacedKind));
}

/**
 * When the account was first seen, recorded the first time pacing looks at it
 * (its first job). The first call ever marks every account already present as
 * warmed. Never throws (pacing must not stop a job over a settings file).
 */
export function firstSeen(id: string, now = Date.now()): { firstSeen: number; warmed: boolean } {
  try {
    const all = readSettings();
    const rec = all.accounts?.[id];
    if (rec && all.warmupInit) return { firstSeen: rec.firstSeen, warmed: Boolean(rec.warmed) };
    const accounts = { ...(all.accounts ?? {}) };
    if (!all.warmupInit) {
      for (const acc of presentAccounts()) accounts[acc] ??= { firstSeen: now, warmed: true };
      all.warmupInit = now;
    }
    accounts[id] ??= { firstSeen: now };
    all.accounts = accounts;
    writeSettings(all);
    return { firstSeen: accounts[id].firstSeen, warmed: Boolean(accounts[id].warmed) };
  } catch {
    return { firstSeen: 0, warmed: true };
  }
}

/** The account's warm-up day and the share of its kind's pace it gets; null once warmed (or warm-up off). */
export function warmupFor(id: string, now = Date.now()): { day: number; factor: number } | null {
  const kind = accountService(id) as PacedKind;
  if (!PACED_KINDS.includes(kind) || !warmupSettings()[kind]) return null;
  const seen = firstSeen(id, now);
  if (seen.warmed || !seen.firstSeen) return null;
  const day = Math.floor((now - seen.firstSeen) / DAY) + 1;
  const factor = WARMUP_STEPS[day - 1];
  return factor === undefined ? null : { day, factor };
}

/** A kind's pace scaled for warm-up: caps × factor (at least 1), gap × 2. */
export function warmedPace(p: Pace, w: { factor: number } | null): Pace {
  if (!w) return p;
  return {
    gapS: p.gapS * 2,
    perHour: p.perHour ? Math.max(1, Math.round(p.perHour * w.factor)) : 0,
    perDay: p.perDay ? Math.max(1, Math.round(p.perDay * w.factor)) : 0,
  };
}

/** The pace that applies to an account (warm-up included), or null when it is not paced (API keys, unknown kinds, all limits 0). */
export function paceFor(id: string, now = Date.now()): Pace | null {
  const kind = accountService(id) as PacedKind;
  if (!PACED_KINDS.includes(kind)) return null;
  const base = paceSettings()[kind];
  if (!(base.gapS || base.perHour || base.perDay)) return null;
  return warmedPace(base, warmupFor(id, now));
}

/**
 * Is the account at its pace, given its recent starts: until when, and why.
 * The latest of the three limits wins (all must allow a start).
 */
export function paceBlock(id: string, starts: number[] = [], now = Date.now()): { until: number; reason: string } | null {
  if (!starts.length) return null;
  const p = paceFor(id, now);
  if (!p) return null;
  const sorted = [...starts].sort((a, b) => a - b);
  const blocks: { until: number; reason: string }[] = [];
  const last = sorted[sorted.length - 1];
  if (p.gapS && now - last < p.gapS * 1000) blocks.push({ until: last + p.gapS * 1000, reason: `${p.gapS}s between jobs` });
  const inHour = sorted.filter((t) => now - t < HOUR);
  if (p.perHour && inHour.length >= p.perHour) blocks.push({ until: inHour[inHour.length - p.perHour] + HOUR, reason: `${p.perHour} per hour reached` });
  const inDay = sorted.filter((t) => now - t < DAY);
  if (p.perDay && inDay.length >= p.perDay) blocks.push({ until: inDay[inDay.length - p.perDay] + DAY, reason: `${p.perDay} per day reached` });
  return blocks.sort((a, b) => b.until - a.until)[0] ?? null;
}

/** Starts in the last hour and day, and when the next one is allowed (null: now). */
export function paceUsage(
  id: string,
  starts: number[] = [],
  now = Date.now(),
): { hour: number; day: number; nextAt: number | null; warmup: { day: number; factor: number } | null; limits: Pace | null } {
  return {
    hour: starts.filter((t) => now - t < HOUR).length,
    day: starts.filter((t) => now - t < DAY).length,
    nextAt: paceBlock(id, starts, now)?.until ?? null,
    warmup: warmupFor(id, now),
    limits: paceFor(id, now),
  };
}
