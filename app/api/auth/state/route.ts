import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth/server';
import { countUsers } from '@/lib/auth/session';

/** For /login: is there an owner yet (else the page sets one up), and who is signed in. */
export async function GET() {
  const [n, user] = await Promise.all([countUsers(), currentUser()]);
  return NextResponse.json({ setup: n === 0, user: user ? { username: user.username, role: user.role } : null });
}
