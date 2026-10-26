import { NextResponse, type NextRequest } from 'next/server';
import { isApi, isOwnerOnly, isPublic, SESSION_COOKIE } from './lib/auth/access';
import { hasUsers, userForToken } from './lib/auth/session';
import { bearerToken, userForApiToken } from './lib/auth/tokens';
import { checkTokenRequest } from './lib/auth/tokenPolicy';

/**
 * Every request needs a signed-in user (lib/auth), except sign-in itself,
 * shared review links and the public files they show (lib/auth/access.ts).
 * The app listens on the whole network, so this is the door.
 *
 *   no user yet          → /login, which then makes the owner account
 *   not signed in        → pages: /login?next=…   API: 401
 *   API token            → Authorization: Bearer ct_… acts as the user who made it, within
 *                          the token's rules (address, speed, spending, daily cap —
 *                          lib/auth/tokenPolicy.ts); every token request is logged
 *   member on owner-only → pages: /login/forbidden  API: 403
 *
 * The session lookup is cached a few seconds per process (lib/auth/session.ts),
 * so this stays a cookie read on most requests. Route handlers that change
 * users check again themselves.
 */
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (isPublic(path)) return NextResponse.next();

  // Scripts and agents send an API token (Settings › API tokens) instead of the cookie.
  const bearer = bearerToken(req.headers.get('authorization'));
  const tokenUser = bearer ? await userForApiToken(bearer).catch(() => null) : null;
  const user = bearer ? tokenUser : await userForToken(req.cookies.get(SESSION_COOKIE)?.value).catch(() => null);
  if (!user) {
    if (isApi(path)) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
    const to = new URL('/login', req.url);
    // With no user at all, /login shows the owner set-up; otherwise it comes back here after signing in.
    if ((await hasUsers().catch(() => true)) && path !== '/') to.searchParams.set('next', path + req.nextUrl.search);
    return NextResponse.redirect(to);
  }
  if (tokenUser) {
    const v = await checkTokenRequest(tokenUser.token, req.method, path, req.headers);
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: v.status, headers: v.headers });
  }
  if (user.role !== 'owner' && isOwnerOnly(path)) {
    if (isApi(path)) return NextResponse.json({ error: 'Only the owner can do this.' }, { status: 403 });
    return NextResponse.redirect(new URL('/login/forbidden', req.url));
  }
  return NextResponse.next();
}

export const config = {
  // Everything but Next's own build files and the image optimiser.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
