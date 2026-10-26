import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE } from '@/lib/auth/access';
import { clearedCookie } from '@/lib/auth/server';
import { endSession } from '@/lib/auth/session';

/** Sign this browser out. */
export async function POST() {
  await endSession((await cookies()).get(SESSION_COOKIE)?.value);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(clearedCookie());
  return res;
}
