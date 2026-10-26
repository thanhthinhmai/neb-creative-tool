import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { appUsers } from '@/lib/db/schema';
import { hashPassword, passwordProblem, verifyPassword } from '@/lib/auth/password';
import { requireUser } from '@/lib/auth/server';
import { endAllSessions } from '@/lib/auth/session';

/** Change your own password: { current, next }. Other browsers signed in as you are signed out; this one stays. */
export async function POST(req: Request) {
  const auth = await requireUser(undefined, { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  const [me] = await db.select().from(appUsers).where(eq(appUsers.id, auth.user.id));
  if (!me || !(await verifyPassword(String(body?.current ?? ''), me.passwordHash)))
    return NextResponse.json({ error: 'The current password is wrong.' }, { status: 400 });
  const next = String(body?.next ?? '');
  const weak = passwordProblem(next);
  if (weak) return NextResponse.json({ error: weak }, { status: 400 });
  await db
    .update(appUsers)
    .set({ passwordHash: await hashPassword(next) })
    .where(eq(appUsers.id, me.id));
  await endAllSessions(me.id, auth.user.sessionId);
  return NextResponse.json({ ok: true });
}
