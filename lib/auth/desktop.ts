import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { appUsers } from '../db/schema';
import { hashPassword } from './password';
import { forgetHasUsers } from './session';

/**
 * Sign-in by license: the desktop app's own window on the server computer goes
 * straight in as the owner. desktop/main.ts makes a random secret at each start
 * and hands it only to this server (CT_DESKTOP_LOGIN), and only when the build
 * uses license keys. Nobody on the network has it, so everyone else signs in
 * with a name and password. A license that stopped closes the whole app first
 * (proxy.ts, lib/license/gate.ts).
 */

const secret = () => process.env.CT_DESKTOP_LOGIN?.trim() ?? '';
export const desktopLoginOn = () => secret().length >= 32;

const digest = (s: string) => createHash('sha256').update(s).digest();
export function desktopSecretOk(given: string | null): boolean {
  return desktopLoginOn() && Boolean(given) && timingSafeEqual(digest(given!), digest(secret()));
}

const firstOwner = async () =>
  (
    await db
      .select({ id: appUsers.id, username: appUsers.username })
      .from(appUsers)
      .where(and(eq(appUsers.role, 'owner'), eq(appUsers.disabled, false)))
      .orderBy(asc(appUsers.createdAt))
      .limit(1)
  )[0];

/**
 * The oldest owner that is on. On a new install (no user at all) "owner" is made,
 * with a random password nobody knows: Settings › Users sets one when it is needed
 * to sign in from another computer.
 */
export async function desktopOwner(): Promise<{ id: string; username: string } | null> {
  const found = await firstOwner();
  if (found) return found;
  const hash = await hashPassword(randomBytes(32).toString('base64url'));
  // Only while the table is empty, in one statement (as in /api/auth/setup).
  await db.execute(sql`insert into ${appUsers} (username, password_hash, role) select 'owner', ${hash}, 'owner' where not exists (select 1 from ${appUsers})`);
  forgetHasUsers();
  return (await firstOwner()) ?? null;
}

// "Open in browser" (tray): a link that works once, for a minute.
const TICKET_MS = 60_000;
const tickets = new Map<string, number>();

export function newTicket(): string {
  const now = Date.now();
  for (const [t, until] of tickets) if (until < now) tickets.delete(t);
  const t = randomBytes(32).toString('base64url');
  tickets.set(t, now + TICKET_MS);
  return t;
}

export function takeTicket(t: string | null): boolean {
  const until = t ? tickets.get(t) : undefined;
  if (!t || !until) return false;
  tickets.delete(t);
  return until >= Date.now();
}
