import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { appUsers } from '@/lib/db/schema';
import { hashPassword, normaliseUsername, verifyPassword } from '@/lib/auth/password';
import { clientIp, isHttps, sessionCookie } from '@/lib/auth/server';
import { clearFailures, createSession, lockedUntil, noteFailure } from '@/lib/auth/session';

const WRONG = 'Wrong user name or password.';
// Compared against when the name does not exist, so a wrong name takes as long as a wrong password.
let dummy: Promise<string> | null = null;

/** Sign in: { username, password } → session cookie. Five failures in 15 minutes lock that name and that address for 15 minutes. */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const username =
    normaliseUsername(String(body?.username ?? '')) ??
    String(body?.username ?? '')
      .trim()
      .toLowerCase()
      .slice(0, 64);
  const password = String(body?.password ?? '');
  const keys = [`user:${username}`, `ip:${await clientIp(req)}`];

  const locked = await lockedUntil(keys);
  if (locked) {
    const min = Math.max(1, Math.ceil((locked - Date.now()) / 60_000));
    return NextResponse.json({ error: `Too many failed sign-ins. Try again in ${min} min.` }, { status: 429 });
  }

  const [user] = await db.select().from(appUsers).where(eq(appUsers.username, username));
  const ok = user ? await verifyPassword(password, user.passwordHash) : await verifyPassword(password, await (dummy ??= hashPassword('not-a-real-password')));
  if (!user || !ok || user.disabled) {
    await noteFailure(keys);
    return NextResponse.json({ error: user?.disabled && ok ? 'This user is turned off. Ask the owner.' : WRONG }, { status: 401 });
  }
  await clearFailures([`user:${username}`]);
  const token = await createSession(user.id, req.headers.get('user-agent'));
  const res = NextResponse.json({ ok: true, user: { username: user.username, role: user.role } });
  res.cookies.set(sessionCookie(token, isHttps(req)));
  return res;
}
