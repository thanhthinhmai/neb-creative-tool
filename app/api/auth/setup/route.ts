import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { appUsers } from '@/lib/db/schema';
import { hashPassword, normaliseUsername, passwordProblem } from '@/lib/auth/password';
import { isHttps, sessionCookie } from '@/lib/auth/server';
import { createSession, forgetHasUsers } from '@/lib/auth/session';

/**
 * The first visit: make the owner account and sign in. Refused as soon as any
 * user exists, so it cannot be used to add an owner later.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const username = normaliseUsername(String(body?.username ?? ''));
  const password = String(body?.password ?? '');
  if (!username) return NextResponse.json({ error: 'User name: 3–32 letters, digits, dot, dash or underscore.' }, { status: 400 });
  const weak = passwordProblem(password);
  if (weak) return NextResponse.json({ error: weak }, { status: 400 });
  const hash = await hashPassword(password);
  // Only while the table is empty, in one statement: two set-ups at once cannot both win.
  const made = await db.execute(
    sql`insert into ${appUsers} (username, password_hash, role) select ${username}, ${hash}, 'owner' where not exists (select 1 from ${appUsers}) returning id`,
  );
  const id = (made.rows?.[0] as { id?: string } | undefined)?.id;
  if (!id) return NextResponse.json({ error: 'The owner account already exists: sign in instead.' }, { status: 409 });
  forgetHasUsers();
  const token = await createSession(id, req.headers.get('user-agent'));
  const res = NextResponse.json({ ok: true, user: { username, role: 'owner' } });
  res.cookies.set(sessionCookie(token, isHttps(req)));
  return res;
}
