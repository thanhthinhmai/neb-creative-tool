import { NextResponse } from 'next/server';
import { and, count, eq, gt } from 'drizzle-orm';
import { db } from '@/lib/db';
import { appSessions, appUsers } from '@/lib/db/schema';
import { hashPassword, normaliseUsername, passwordProblem } from '@/lib/auth/password';
import { requireUser } from '@/lib/auth/server';
import { endAllSessions } from '@/lib/auth/session';

/**
 * The app's users (owner only; also behind proxy.ts).
 *   GET                                   every user, with last sign-in and open sessions
 *   POST   { username, password, role }   add one
 *   PATCH  { id, action: 'reset', password } | { id, action: 'disable' | 'enable' | 'signout' } | { id, action: 'role', role }
 *   DELETE { id }                         remove (not yourself, not the last owner)
 * Password hashes never leave the server.
 */

async function list() {
  const sessions = await db
    .select({ userId: appSessions.userId, n: count() })
    .from(appSessions)
    .where(gt(appSessions.expiresAt, new Date()))
    .groupBy(appSessions.userId);
  const users = await db
    .select({
      id: appUsers.id,
      username: appUsers.username,
      role: appUsers.role,
      disabled: appUsers.disabled,
      createdAt: appUsers.createdAt,
      lastLoginAt: appUsers.lastLoginAt,
    })
    .from(appUsers)
    .orderBy(appUsers.createdAt);
  return users.map((u) => ({ ...u, sessions: sessions.find((s) => s.userId === u.id)?.n ?? 0 }));
}

async function owners(): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(appUsers)
    .where(and(eq(appUsers.role, 'owner'), eq(appUsers.disabled, false)));
  return r?.n ?? 0;
}

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  return NextResponse.json({ users: await list(), me: auth.user.id });
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  const username = normaliseUsername(String(body?.username ?? ''));
  if (!username) return fail('User name: 3–32 letters, digits, dot, dash or underscore.');
  const weak = passwordProblem(String(body?.password ?? ''));
  if (weak) return fail(weak);
  const role = body?.role === 'owner' ? 'owner' : 'member';
  const [exists] = await db.select({ id: appUsers.id }).from(appUsers).where(eq(appUsers.username, username));
  if (exists) return fail('That user name is taken.');
  await db.insert(appUsers).values({ username, passwordHash: await hashPassword(String(body.password)), role });
  return NextResponse.json({ users: await list() });
}

export async function PATCH(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  const id = String(body?.id ?? '');
  const [u] = await db.select().from(appUsers).where(eq(appUsers.id, id));
  if (!u) return fail('No such user.', 404);
  const lastOwner = u.role === 'owner' && !u.disabled && (await owners()) <= 1;
  switch (body?.action) {
    case 'reset': {
      const weak = passwordProblem(String(body?.password ?? ''));
      if (weak) return fail(weak);
      await db
        .update(appUsers)
        .set({ passwordHash: await hashPassword(String(body.password)) })
        .where(eq(appUsers.id, id));
      await endAllSessions(id, id === auth.user.id ? auth.user.sessionId : undefined);
      break;
    }
    case 'disable':
      if (id === auth.user.id) return fail('You cannot turn yourself off.');
      if (lastOwner) return fail('This is the only owner: make another owner first.');
      await db.update(appUsers).set({ disabled: true }).where(eq(appUsers.id, id));
      await endAllSessions(id);
      break;
    case 'enable':
      await db.update(appUsers).set({ disabled: false }).where(eq(appUsers.id, id));
      break;
    case 'signout':
      await endAllSessions(id, id === auth.user.id ? auth.user.sessionId : undefined);
      break;
    case 'role': {
      const role = body?.role === 'owner' ? 'owner' : 'member';
      if (role === 'member' && lastOwner) return fail('This is the only owner: make another owner first.');
      if (role === 'member' && id === auth.user.id) return fail('Ask another owner to change your role.');
      await db.update(appUsers).set({ role }).where(eq(appUsers.id, id));
      await endAllSessions(id, id === auth.user.id ? auth.user.sessionId : undefined);
      break;
    }
    default:
      return fail('unknown action');
  }
  return NextResponse.json({ users: await list() });
}

export async function DELETE(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  const id = String(body?.id ?? '');
  if (id === auth.user.id) return fail('You cannot remove yourself.');
  const [u] = await db.select().from(appUsers).where(eq(appUsers.id, id));
  if (!u) return fail('No such user.', 404);
  if (u.role === 'owner' && !u.disabled && (await owners()) <= 1) return fail('This is the only owner.');
  await db.delete(appUsers).where(eq(appUsers.id, id));
  await endAllSessions(id);
  return NextResponse.json({ users: await list() });
}
