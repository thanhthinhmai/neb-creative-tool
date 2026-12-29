import { NextResponse } from 'next/server';
import { desktopLoginOn, desktopOwner, desktopSecretOk, newTicket, takeTicket } from '@/lib/auth/desktop';
import { currentUser, isHttps, sessionCookie } from '@/lib/auth/server';
import { createSession } from '@/lib/auth/session';

/**
 * Sign-in by license, for the desktop app on the server computer (lib/auth/desktop.ts).
 *   POST { }                (X-CT-Desktop: the app's secret) → an owner session cookie; none when the cookie sent is already an owner's
 *   POST { ticket: true }   (same header) → { ticket }, for one browser within a minute
 *   GET  ?ticket=…          signs that browser in and opens the app
 */
export async function POST(req: Request) {
  if (!desktopLoginOn()) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
  if (!desktopSecretOk(req.headers.get('x-ct-desktop'))) return NextResponse.json({ error: 'Only the desktop app can do this.' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  if (body?.ticket === true) return NextResponse.json({ ok: true, ticket: newTicket() });
  const now = await currentUser();
  if (now?.role === 'owner' && now.via === 'session') return NextResponse.json({ ok: true, user: { username: now.username, role: now.role } });
  const owner = await desktopOwner();
  if (!owner) return NextResponse.json({ error: 'No owner account is turned on.' }, { status: 409 });
  const res = NextResponse.json({ ok: true, user: { username: owner.username, role: 'owner' } });
  res.cookies.set(sessionCookie(await createSession(owner.id, req.headers.get('user-agent')), isHttps(req)));
  return res;
}

export async function GET(req: Request) {
  // A relative address: the browser stays on the host it came with, where the cookie is.
  const res = new NextResponse(null, { status: 303, headers: { location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
  // A used or old link just opens the app, which asks to sign in.
  if (!desktopLoginOn() || !takeTicket(new URL(req.url).searchParams.get('ticket'))) return res;
  const owner = await desktopOwner();
  if (owner) res.cookies.set(sessionCookie(await createSession(owner.id, req.headers.get('user-agent')), isHttps(req)));
  return res;
}
