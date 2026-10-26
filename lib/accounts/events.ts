import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { profileDir } from '../browser/chrome';
import { notifyEvent, type AccountEvent, type AccountEventKind } from '../notify';

/**
 * What happened to each account, newest last, one JSON line per event
 * (account-events.jsonl next to the other stores): rests and why, strikes,
 * sign-ins gone, jobs moved to the next account, every account of a kind
 * unusable, proxies down or changing IP, pace caps reached, hand changes.
 * Shown under each account ("History") and passed on to lib/notify for the
 * ones that need a person.
 *
 * Kept 14 days and under ~5 MB, trimmed now and then on write. Ids, kinds and
 * plain sentences only — never a key, token or proxy password. Logging never
 * throws into a job.
 */

export type { AccountEvent, AccountEventKind };

const KEEP_MS = 14 * 24 * 60 * 60_000;
const MAX_BYTES = 5 * 1024 * 1024;
const TRIM_TO_BYTES = 4 * 1024 * 1024;
const file = () => path.join(path.dirname(profileDir('flow')), 'account-events.jsonl');

let writesSinceTrim = 0;

function trim(): void {
  const now = Date.now();
  const lines = readFileSync(file(), 'utf8').split('\n').filter(Boolean);
  const keep: string[] = [];
  let bytes = 0;
  // Newest first, until the size or age limit.
  for (let i = lines.length - 1; i >= 0; i--) {
    let at = 0;
    try {
      at = (JSON.parse(lines[i]) as AccountEvent).at;
    } catch {
      continue;
    }
    if (now - at > KEEP_MS || bytes + lines[i].length + 1 > TRIM_TO_BYTES) break;
    keep.push(lines[i]);
    bytes += lines[i].length + 1;
  }
  const tmp = `${file()}.${process.pid}.tmp`;
  writeFileSync(tmp, keep.reverse().join('\n') + (keep.length ? '\n' : ''));
  renameSync(tmp, file());
}

/** Record an event (and hand it to the notifier). Never throws. */
export function logEvent(event: Omit<AccountEvent, 'at'> & { at?: number }): void {
  const e: AccountEvent = { at: event.at ?? Date.now(), account: event.account, kind: event.kind, text: event.text.replace(/\s+/g, ' ').slice(0, 300) };
  try {
    mkdirSync(path.dirname(file()), { recursive: true });
    appendFileSync(file(), JSON.stringify(e) + '\n');
    if (++writesSinceTrim >= 50 || statSync(file()).size > MAX_BYTES) {
      writesSinceTrim = 0;
      trim();
    }
  } catch {
    /* a log that fails must not stop a job */
  }
  void notifyEvent(e).catch(() => {});
}

/** A job left this account for the next one (called where the switch happens). */
export function logSwitch(fromId: string, reason: string): void {
  logEvent({ account: fromId, kind: 'switch', text: `Job moved to the next account: ${reason}` });
}

/** Events, newest first: of one account (or a kind, e.g. "browser:flow" also matches "browser:flow-2"), since a time, at most `limit`. */
export function readEvents(opts: { account?: string | null; since?: number | null; limit?: number } = {}): AccountEvent[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 1000));
  let lines: string[];
  try {
    lines = readFileSync(file(), 'utf8').split('\n');
  } catch {
    return [];
  }
  const out: AccountEvent[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    if (!lines[i]) continue;
    let e: AccountEvent;
    try {
      e = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (opts.since && e.at < opts.since) break;
    if (opts.account && e.account !== opts.account) continue;
    out.push(e);
  }
  return out;
}

// Pace caps are met on every pick while they hold: one event per cap window.
const pacedLogged = new Map<string, number>();

/** An account reached an hour/day cap (logged once per window; the gap between jobs is not an event). */
export function logPace(id: string, reason: string, until: number): void {
  if (!/per (hour|day) reached/.test(reason)) return;
  const key = `${id}|${reason}`;
  if (pacedLogged.get(key) === until) return;
  pacedLogged.set(key, until);
  logEvent({ account: id, kind: 'pace', text: `${reason}; free again at ${new Date(until).toLocaleTimeString()}` });
}
