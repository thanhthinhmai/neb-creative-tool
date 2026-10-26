import { createHash, randomBytes } from 'node:crypto';
import { and, count, desc, eq, gt, gte, isNotNull, isNull, or } from 'drizzle-orm';
import { db } from '../db';
import { apiTokenRequests, apiTokens, appUsers } from '../db/schema';
import type { SessionUser } from './session';

/**
 * API tokens (Settings › API tokens): for scripts and AI agents that call the
 * app's API. Sent as `Authorization: Bearer ct_…`. Only the SHA-256 is stored;
 * the token is shown once when made. A token acts as the user who made it,
 * limited to its own role (an owner can make a member-only token), and stops
 * working when it ends, is revoked, or that user is turned off or removed.
 * Each token also carries its rules — may it spend, how many paid calls a day,
 * how fast, from which addresses — enforced by proxy.ts (lib/auth/tokenPolicy.ts).
 * Not cached: proxy.ts and the route handlers are separate module copies, so a
 * cache cleared on revoke in one would keep a revoked token alive in the other.
 * One indexed lookup per request; revoking works on the very next request.
 */

export const TOKEN_PREFIX = 'ct_';
const TOUCH_MS = 5 * 60_000;
export const MAX_TOKENS = 50;
export const EXPIRY_DAYS = [7, 30, 90, 365] as const;

export interface TokenRules {
  canSpend: boolean;
  dailyPaidLimit: number | null;
  rateLimit: number;
  allowIps: string[];
  alertPaidAt: number | null;
}

export interface TokenPolicy extends TokenRules {
  id: string;
  name: string;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** The token out of an Authorization header, or null. */
export function bearerToken(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? '');
  return m && m[1].startsWith(TOKEN_PREFIX) ? m[1] : null;
}

/** The user a token acts as, with the token's rules; null when unknown, ended, or the user is off. */
export async function userForApiToken(token: string | null | undefined): Promise<(SessionUser & { token: TokenPolicy }) | null> {
  if (!token || !token.startsWith(TOKEN_PREFIX) || token.length < 30 || token.length > 100) return null;
  const [row] = await db
    .select({
      tid: apiTokens.id,
      name: apiTokens.name,
      tokenRole: apiTokens.role,
      lastUsedAt: apiTokens.lastUsedAt,
      canSpend: apiTokens.canSpend,
      dailyPaidLimit: apiTokens.dailyPaidLimit,
      rateLimit: apiTokens.rateLimit,
      allowIps: apiTokens.allowIps,
      alertPaidAt: apiTokens.alertPaidAt,
      id: appUsers.id,
      username: appUsers.username,
      role: appUsers.role,
      disabled: appUsers.disabled,
    })
    .from(apiTokens)
    .innerJoin(appUsers, eq(appUsers.id, apiTokens.userId))
    .where(and(eq(apiTokens.tokenHash, hash(token)), or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date()))));
  if (!row || row.disabled) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > TOUCH_MS) {
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.tid)).catch(() => {});
  }
  return {
    id: row.id,
    username: row.username,
    // Never more than the user's own role: a token of an owner made member stays member.
    role: row.role === 'owner' && row.tokenRole === 'owner' ? 'owner' : 'member',
    sessionId: `token:${row.tid}`,
    via: 'token',
    token: {
      id: row.tid,
      name: row.name,
      canSpend: row.canSpend,
      dailyPaidLimit: row.dailyPaidLimit,
      rateLimit: row.rateLimit,
      allowIps: row.allowIps,
      alertPaidAt: row.alertPaidAt,
    },
  };
}

/** Midnight of today on this computer: "per day" limits reset then. */
export function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Paid calls let through today for a token. */
export async function paidCallsToday(tokenId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(apiTokenRequests)
    .where(
      and(eq(apiTokenRequests.tokenId, tokenId), isNotNull(apiTokenRequests.paid), eq(apiTokenRequests.outcome, 'allowed'), gte(apiTokenRequests.at, startOfToday())),
    );
  return r?.n ?? 0;
}

export interface ApiTokenRow extends TokenRules {
  id: string;
  name: string;
  prefix: string;
  role: 'owner' | 'member';
  username: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  /** Today: requests, paid calls let through, requests stopped. */
  today: { requests: number; paid: number; blocked: number };
}

export async function listApiTokens(): Promise<ApiTokenRow[]> {
  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      role: apiTokens.role,
      username: appUsers.username,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      expiresAt: apiTokens.expiresAt,
      canSpend: apiTokens.canSpend,
      dailyPaidLimit: apiTokens.dailyPaidLimit,
      rateLimit: apiTokens.rateLimit,
      allowIps: apiTokens.allowIps,
      alertPaidAt: apiTokens.alertPaidAt,
    })
    .from(apiTokens)
    .innerJoin(appUsers, eq(appUsers.id, apiTokens.userId))
    .orderBy(desc(apiTokens.createdAt));
  const counts = await db
    .select({ tokenId: apiTokenRequests.tokenId, paid: apiTokenRequests.paid, outcome: apiTokenRequests.outcome, n: count() })
    .from(apiTokenRequests)
    .where(gte(apiTokenRequests.at, startOfToday()))
    .groupBy(apiTokenRequests.tokenId, apiTokenRequests.paid, apiTokenRequests.outcome);
  return rows.map((r) => {
    const mine = counts.filter((c) => c.tokenId === r.id);
    return {
      ...r,
      today: {
        requests: mine.reduce((a, c) => a + c.n, 0),
        paid: mine.filter((c) => c.paid && c.outcome === 'allowed').reduce((a, c) => a + c.n, 0),
        blocked: mine.filter((c) => c.outcome !== 'allowed' && c.outcome !== 'replay').reduce((a, c) => a + c.n, 0),
      },
    };
  });
}

/** The last requests of one token (newest first). */
export async function tokenRequests(tokenId: string, limit = 100) {
  return db
    .select({ at: apiTokenRequests.at, method: apiTokenRequests.method, path: apiTokenRequests.path, paid: apiTokenRequests.paid, outcome: apiTokenRequests.outcome, ip: apiTokenRequests.ip })
    .from(apiTokenRequests)
    .where(eq(apiTokenRequests.tokenId, tokenId))
    .orderBy(desc(apiTokenRequests.at))
    .limit(Math.min(500, Math.max(1, limit)));
}

/** Make a token; returns the token itself (shown once) and its id. */
export async function createApiToken(
  args: { userId: string; name: string; role: 'owner' | 'member'; days: number | null } & Partial<TokenRules>,
): Promise<{ token: string; id: string }> {
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const [row] = await db
    .insert(apiTokens)
    .values({
      name: args.name,
      tokenHash: hash(token),
      prefix: token.slice(0, 9),
      userId: args.userId,
      role: args.role,
      expiresAt: args.days ? new Date(Date.now() + args.days * 86_400_000) : null,
      canSpend: args.canSpend ?? false,
      dailyPaidLimit: args.dailyPaidLimit ?? null,
      rateLimit: args.rateLimit ?? 60,
      allowIps: args.allowIps ?? [],
      alertPaidAt: args.alertPaidAt ?? null,
    })
    .returning({ id: apiTokens.id });
  return { token, id: row.id };
}

/** Change a token's name or rules; false when there is no such token. Takes effect on the next request. */
export async function updateApiToken(id: string, change: Partial<TokenRules> & { name?: string }): Promise<boolean> {
  const done = await db.update(apiTokens).set(change).where(eq(apiTokens.id, id)).returning({ id: apiTokens.id });
  return done.length > 0;
}

/** Revoke a token; false when there is no such token. Works on the next request. */
export async function revokeApiToken(id: string): Promise<boolean> {
  const gone = await db.delete(apiTokens).where(eq(apiTokens.id, id)).returning({ id: apiTokens.id });
  return gone.length > 0;
}
