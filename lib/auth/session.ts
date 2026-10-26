import { createHash, randomBytes } from 'node:crypto';
import { and, count, eq, gt, lt, sql } from 'drizzle-orm';
import { db } from '../db';
import { appLoginFailures, appSessions, appUsers } from '../db/schema';

/**
 * Sessions of the app's sign-in. The cookie holds a random 32-byte token; the
 * table holds only its SHA-256, the user and when it ends (30 days, renewed
 * while used). A lookup is cached for a few seconds per process so the proxy
 * that checks every request stays fast; signing out, disabling a user or
 * "sign out everywhere" clear the cache here and take effect everywhere within
 * those seconds.
 */

export const SESSION_DAYS = 30;
const CACHE_MS = 15_000;
/** Renew lastSeen / expiry at most this often. */
const TOUCH_MS = 10 * 60_000;

export interface SessionUser {
  id: string;
  username: string;
  role: 'owner' | 'member';
  sessionId: string;
  /** How the request signed in: a browser cookie, or an API token (lib/auth/tokens.ts). */
  via?: 'session' | 'token';
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const cache = new Map<string, { user: SessionUser | null; until: number; touched: number }>();

export function clearSessionCache(): void {
  cache.clear();
}

export async function countUsers(): Promise<number> {
  const [r] = await db.select({ n: count() }).from(appUsers);
  return r?.n ?? 0;
}

let hasUsersCache: { value: boolean; until: number } | null = null;
/** Is there any user yet (cached briefly; false sends every page to the owner set-up). */
export async function hasUsers(): Promise<boolean> {
  if (hasUsersCache && hasUsersCache.until > Date.now() && hasUsersCache.value) return true;
  const value = (await countUsers()) > 0;
  hasUsersCache = { value, until: Date.now() + CACHE_MS };
  return value;
}
export function forgetHasUsers(): void {
  hasUsersCache = null;
}

/** A new session for a user: the token to put in the cookie. */
export async function createSession(userId: string, userAgent: string | null): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.insert(appSessions).values({
    tokenHash: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
    userAgent: userAgent?.slice(0, 300) ?? null,
  });
  await db.update(appUsers).set({ lastLoginAt: new Date() }).where(eq(appUsers.id, userId));
  // Ended sessions are dropped now and then.
  await db.delete(appSessions).where(lt(appSessions.expiresAt, new Date()));
  return token;
}

/** The signed-in user for a cookie token; null when missing, ended, revoked or the user is disabled. */
export async function userForToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const h = hashToken(token);
  const hit = cache.get(h);
  if (hit && hit.until > Date.now()) return hit.user;
  const [row] = await db
    .select({
      sid: appSessions.id,
      expiresAt: appSessions.expiresAt,
      lastSeenAt: appSessions.lastSeenAt,
      id: appUsers.id,
      username: appUsers.username,
      role: appUsers.role,
      disabled: appUsers.disabled,
    })
    .from(appSessions)
    .innerJoin(appUsers, eq(appUsers.id, appSessions.userId))
    .where(and(eq(appSessions.tokenHash, h), gt(appSessions.expiresAt, new Date())));
  const user: SessionUser | null = row && !row.disabled ? { id: row.id, username: row.username, role: row.role, sessionId: row.sid, via: 'session' } : null;
  if (row && user && Date.now() - row.lastSeenAt.getTime() > TOUCH_MS) {
    // Still in use: seen now, and good for another 30 days.
    await db
      .update(appSessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) })
      .where(eq(appSessions.id, row.sid))
      .catch(() => {});
  }
  if (cache.size > 2000) cache.clear();
  cache.set(h, { user, until: Date.now() + CACHE_MS, touched: Date.now() });
  return user;
}

export async function endSession(token: string | undefined | null): Promise<void> {
  if (!token) return;
  await db.delete(appSessions).where(eq(appSessions.tokenHash, hashToken(token)));
  cache.delete(hashToken(token));
}

/** Sign a user out of every browser (or every browser but one). */
export async function endAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
  const where = exceptSessionId ? and(eq(appSessions.userId, userId), sql`${appSessions.id} <> ${exceptSessionId}`) : eq(appSessions.userId, userId);
  await db.delete(appSessions).where(where);
  clearSessionCache();
}

// ── Failed sign-ins ───────────────────────────────────────────────────────

const WINDOW_MS = 15 * 60_000;
const MAX_FAILS = 5;

/** Is this name or address locked (5 failures in the last 15 minutes)? Returns when it opens again. */
export async function lockedUntil(keys: string[]): Promise<number | null> {
  const since = new Date(Date.now() - WINDOW_MS);
  let until: number | null = null;
  for (const key of keys) {
    const rows = await db
      .select({ at: appLoginFailures.at })
      .from(appLoginFailures)
      .where(and(eq(appLoginFailures.key, key), gt(appLoginFailures.at, since)))
      .orderBy(appLoginFailures.at);
    if (rows.length >= MAX_FAILS) {
      const opens = rows[rows.length - MAX_FAILS].at.getTime() + WINDOW_MS;
      until = Math.max(until ?? 0, opens);
    }
  }
  return until;
}

export async function noteFailure(keys: string[]): Promise<void> {
  await db.insert(appLoginFailures).values(keys.map((key) => ({ key })));
  await db.delete(appLoginFailures).where(lt(appLoginFailures.at, new Date(Date.now() - 24 * 3_600_000)));
}

export async function clearFailures(keys: string[]): Promise<void> {
  for (const key of keys) await db.delete(appLoginFailures).where(eq(appLoginFailures.key, key));
}
