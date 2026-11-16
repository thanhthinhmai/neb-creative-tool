import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { markNeedsLogin } from '../accounts/health';
import { claudeConfigDir, claudeEnv, claudeExe, claudeId, claudeSlots, forgetClaudeStatus } from './auth';

/**
 * Keeps each Claude · plan account's sign-in alive while it sits unused.
 *
 * Claude Code signs in with a short access token (about 8 hours) and a
 * refresh token, and refreshes only when it is run. Two things lost the sign-in
 * of an account left alone for a few days (claude:1, 2026-11-09: its
 * credentials were left with no refresh token, `auth status` said signed out):
 *
 * - The refresh token is single-use (each refresh hands out a new one). After
 *   a quiet spell every token is expired, and the first burst of calls — a QC
 *   pass starts several Claude Code processes on the same account at once —
 *   all refreshed with the same token: one won, the others were refused, and
 *   Claude Code cleared the sign-in. → ensureFresh(): before a call, an
 *   expired token is refreshed by ONE process (a lock file shared by the app
 *   server and the worker); the others wait for it.
 * - Left unused long enough, the refresh token itself lapses. → the keep-alive:
 *   every 5 minutes, an account whose token has run out is refreshed with the
 *   smallest call there is (one word from Haiku), so its sign-in never goes
 *   stale while nobody uses it.
 *
 * Claude Code refreshes only a token that has run out (a run an hour before
 * changed nothing — tested 2026-11-16), so both wait for the expiry; a run
 * that still leaves it unchanged is not repeated for 10 minutes.
 *
 * Nothing here reads or sends the tokens: Claude Code itself refreshes them.
 */

const LOCK_STALE_MS = 3 * 60_000;
/** Counted as run out this long before the expiry (clocks differ a little). */
const MARGIN_MS = 30_000;
const COOLDOWN_MS = 10 * 60_000;

interface Creds {
  expiresAt: number;
  hasRefresh: boolean;
}

function creds(slot: number): Creds | null {
  try {
    const j = JSON.parse(readFileSync(path.join(claudeConfigDir(slot), '.credentials.json'), 'utf8')) as { claudeAiOauth?: { expiresAt?: number; refreshToken?: string } };
    const o = j.claudeAiOauth;
    if (!o) return null;
    return { expiresAt: Number(o.expiresAt) || 0, hasRefresh: Boolean(o.refreshToken) };
  } catch {
    return null;
  }
}

const lockFile = (slot: number) => path.join(claudeConfigDir(slot), '.refresh.lock');

function takeLock(slot: number): boolean {
  const file = lockFile(slot);
  try {
    closeSync(openSync(file, 'wx'));
    return true;
  } catch {
    // Held by a process that died: taken over.
    try {
      if (Date.now() - statSync(file).mtimeMs > LOCK_STALE_MS) {
        rmSync(file, { force: true });
        closeSync(openSync(file, 'wx'));
        return true;
      }
    } catch {
      /* another process took it first */
    }
    return false;
  }
}

/** One word from Haiku on this account: Claude Code refreshes its sign-in first. */
async function poke(slot: number): Promise<void> {
  const env = await claudeEnv(slot);
  await new Promise<void>((resolve) => {
    const c = spawn(claudeExe(), ['-p', 'Reply with the word OK.', '--model', 'haiku', '--max-turns', '1', '--output-format', 'text', '--no-session-persistence', '--setting-sources', ''], { env, windowsHide: true });
    c.stdout.on('data', () => {});
    c.stderr.on('data', () => {});
    const t = setTimeout(() => c.kill(), 90_000);
    c.on('error', () => {
      clearTimeout(t);
      resolve();
    });
    c.on('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

const inFlight = new Map<number, Promise<void>>();
/** A refresh that changed nothing, per account: not tried again for a while. */
const fruitless = new Map<number, { expiresAt: number; at: number }>();

/**
 * Refresh this account's sign-in now if its token runs out within `marginMs`,
 * by one process at a time; callers that find a refresh under way wait for it.
 * Never throws: a call that still fails reports its own error.
 */
export function ensureFresh(slot: number, marginMs = MARGIN_MS): Promise<void> {
  const c = creds(slot);
  if (!c?.hasRefresh || c.expiresAt - Date.now() > marginMs) return Promise.resolve();
  const f = fruitless.get(slot);
  if (f && f.expiresAt === c.expiresAt && Date.now() - f.at < COOLDOWN_MS) return Promise.resolve();
  const running = inFlight.get(slot);
  if (running) return running;
  const p = (async () => {
    const before = c.expiresAt;
    const deadline = Date.now() + 2 * 60_000;
    while (!takeLock(slot)) {
      // Another process is refreshing: done when the token moved on.
      await new Promise((r) => setTimeout(r, 1000));
      const now = creds(slot);
      if (!now?.hasRefresh || now.expiresAt !== before || Date.now() > deadline) return;
    }
    try {
      const again = creds(slot);
      if (!again?.hasRefresh || again.expiresAt - Date.now() > marginMs) return;
      await poke(slot);
      const after = creds(slot);
      forgetClaudeStatus(slot);
      if (!after?.hasRefresh) {
        markNeedsLogin(claudeId(slot), 'Claude sign-in expired: sign in again');
        console.warn(`[claude-plan] account #${slot}: the sign-in could not be refreshed — sign in again`);
      } else if (after.expiresAt === again.expiresAt) {
        fruitless.set(slot, { expiresAt: after.expiresAt, at: Date.now() });
      } else {
        fruitless.delete(slot);
        console.log(`[claude-plan] account #${slot}: sign-in refreshed (valid until ${new Date(after.expiresAt).toLocaleString()})`);
      }
    } finally {
      rmSync(lockFile(slot), { force: true });
    }
  })()
    .catch(() => {})
    .finally(() => inFlight.delete(slot));
  inFlight.set(slot, p);
  return p;
}

let started = false;

/** Every 5 minutes, refresh the accounts whose sign-in has run out (app server). */
export function startClaudeKeepAlive(): void {
  if (started) return;
  started = true;
  const tick = async () => {
    for (const slot of claudeSlots()) await ensureFresh(slot).catch(() => {});
  };
  setTimeout(() => void tick(), 90_000);
  setInterval(() => void tick(), 5 * 60_000).unref?.();
}
