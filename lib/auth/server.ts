import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE } from './access';
import { SESSION_DAYS, userForToken, type SessionUser } from './session';
import { bearerToken, userForApiToken } from './tokens';

/**
 * The signed-in user of the request being served (pages, layouts, route handlers); null when none.
 * An `Authorization: Bearer ct_…` API token counts as signing in too (lib/auth/tokens.ts).
 */
export async function currentUser(): Promise<SessionUser | null> {
  const bearer = bearerToken((await headers()).get('authorization'));
  if (bearer) return userForApiToken(bearer);
  return userForToken((await cookies()).get(SESSION_COOKIE)?.value);
}

/** The cookie that carries a session: httpOnly, lax, secure on https, 30 days. */
export function sessionCookie(token: string, https: boolean) {
  return { name: SESSION_COOKIE, value: token, httpOnly: true, sameSite: 'lax' as const, secure: https, path: '/', maxAge: SESSION_DAYS * 86_400 };
}

export function clearedCookie() {
  return { name: SESSION_COOKIE, value: '', httpOnly: true, sameSite: 'lax' as const, path: '/', maxAge: 0 };
}

export function isHttps(req: Request): boolean {
  return new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
}

/** The address a request came from, for counting failed sign-ins. */
export async function clientIp(req: Request): Promise<string> {
  const h = req.headers.get('x-forwarded-for') ?? (await headers()).get('x-forwarded-for') ?? req.headers.get('x-real-ip') ?? '';
  return h.split(',')[0]?.trim() || 'unknown';
}

/**
 * For route handlers: the user, or the 401/403 response to send instead.
 * `browserOnly`: refuse API tokens — for users, passwords and the tokens themselves,
 * so a token handed to an agent can never make more tokens or take over an account.
 */
export async function requireUser(
  role?: 'owner',
  opts: { browserOnly?: boolean } = {},
): Promise<{ user: SessionUser; error?: never } | { user?: never; error: NextResponse }> {
  const user = await currentUser();
  if (!user) return { error: NextResponse.json({ error: 'Sign in first.' }, { status: 401 }) };
  if (opts.browserOnly && user.via === 'token') return { error: NextResponse.json({ error: 'Not with an API token: sign in to the app for this.' }, { status: 403 }) };
  if (role === 'owner' && user.role !== 'owner') return { error: NextResponse.json({ error: 'Only the owner can do this.' }, { status: 403 }) };
  return { user };
}
