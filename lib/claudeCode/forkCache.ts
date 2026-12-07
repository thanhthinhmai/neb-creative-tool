import { createHash } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { claudeConfigDir } from './auth';

/**
 * The prompt cache on the Claude plan, for calls that repeat a large part word for word
 * (the frame check sends the same product photos for every shot of a run).
 *
 * Claude Code caches the system prompt and the LAST block of the request, so a one-off call
 * writes all its own images to the cache (1.25× with a 5-minute life, 2× for the hour) and
 * nothing reads them again: on 2026-12-07 that was dearer than no cache, hence
 * DISABLE_PROMPT_CACHING on one-off calls. What does pay: one base session per shared part
 * (system + product photos, its last block cached), then every call forks it
 * (resume + forkSession), reading the shared part at 0.05× and writing only its own blocks.
 * Measured: each fork read 8,453 cached tokens and wrote ~430 of its own.
 *
 * The base answers a placeholder held to the same schema: a different output format, effort or
 * system prompt changes the cached prefix (a base without the schema read nothing).
 *
 * Tested 2026-12-07 on the frame check (Opus 5.5, Max plan):
 *   - one run of 13 shots, its 4 photos in one base: $0.98 against $1.43 at list price (−31%),
 *     the 5-hour window 2 points against 3;
 *   - 18 shots × 2, one-off vs fork: the same severe faults (17/17) and lettering faults
 *     (design_wrong 19/19), verdicts agreeing 28/36 (a mode with itself: 15–16/18); fork gave
 *     a few minor material notes fewer. Shots of 18 different runs, so bases were barely reused:
 *     there it cost more ($4.36 against $3.64). It pays when a run's shots are checked together.
 * On unless CLAUDE_FORK_CACHE=0.
 */
export function forkCacheOn(): boolean {
  return process.env.CLAUDE_FORK_CACHE !== '0';
}

/** What the base session's turn adds after the shared blocks. */
export const BASE_TURN =
  'These are shared by every request in this conversation. There is nothing to answer yet: reply with the emptiest valid result (no issues, nulls, empty lists). The real request comes in the next message, and only the answer to it counts.';

/** The forked call's own blocks, introduced so the placeholder answer before them is not taken for a result. */
export function forkTurn<B>(own: B[]): (B | { type: 'text'; text: string })[] {
  return [{ type: 'text', text: 'THE REQUEST (the blocks in the message before are part of it; ignore the placeholder answer):' }, ...own];
}

/** A base is forked while its cache lives: 5 minutes from the last read, less a margin. */
const BASE_TTL_MS = 4 * 60_000;

interface Base {
  sid: Promise<string>;
  used: number;
  slot: number;
}
const bases = new Map<string, Base>();

export interface BaseKey {
  slot: number;
  model: string;
  effort: string;
  system: string;
  schema: unknown;
  shared: unknown[];
}

const hashOf = (key: BaseKey) => createHash('sha1').update(JSON.stringify(key)).digest('hex');

/** The session to fork for these shared blocks: the live one, or a new one made by `make`. */
export function baseSession(key: BaseKey, make: () => Promise<string>): Promise<string> {
  const h = hashOf(key);
  const now = Date.now();
  const old = bases.get(h);
  if (old && now - old.used < BASE_TTL_MS) {
    old.used = now;
    return old.sid;
  }
  if (old) void old.sid.then((sid) => dropSession(old.slot, sid)).catch(() => {});
  void sweepStale(key.slot);
  const sid = make();
  bases.set(h, { sid, used: now, slot: key.slot });
  sid.catch(() => bases.get(h)?.sid === sid && bases.delete(h));
  // The base's file goes once nothing has forked it for a while.
  setTimeout(() => sweep(), BASE_TTL_MS + 30_000).unref?.();
  return sid;
}

/** Forget a base whose fork failed: the next call makes a new one. */
export function forgetBase(key: BaseKey): void {
  const h = hashOf(key);
  const old = bases.get(h);
  if (!old) return;
  bases.delete(h);
  void old.sid.then((sid) => dropSession(old.slot, sid)).catch(() => {});
}

function sweep(): void {
  const now = Date.now();
  for (const [h, b] of bases) {
    if (now - b.used < BASE_TTL_MS) continue;
    bases.delete(h);
    void b.sid.then((sid) => dropSession(b.slot, sid)).catch(() => {});
  }
}

const sessionsDir = (slot: number) => path.join(claudeConfigDir(slot), 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));

/**
 * Sessions left by a process that ended before removing them (a base is removed only after
 * its forks stop): older than half an hour, gone. Only the fork cache keeps sessions there.
 */
const swept = new Map<number, number>();
async function sweepStale(slot: number): Promise<void> {
  const now = Date.now();
  if (now - (swept.get(slot) ?? 0) < 10 * 60_000) return;
  swept.set(slot, now);
  const dir = sessionsDir(slot);
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const sid = name.replace(/\.jsonl$/, '');
    if (!/^[0-9a-f-]{36}$/i.test(sid)) continue;
    const info = await stat(path.join(dir, name)).catch(() => null);
    if (info && now - info.mtimeMs > 30 * 60_000) await dropSession(slot, sid);
  }
}

/** Remove a session Claude Code saved (it holds the request's images) from the slot's config folder. */
export async function dropSession(slot: number, sid: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(sid)) return;
  // Claude Code files sessions under projects/<working folder, every other character a dash>.
  const dir = sessionsDir(slot);
  await rm(path.join(dir, `${sid}.jsonl`), { force: true }).catch(() => {});
  await rm(path.join(dir, sid), { recursive: true, force: true }).catch(() => {});
}
