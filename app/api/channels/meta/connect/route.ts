import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { startUrl } from '@/lib/channels/meta/connect';

/**
 * Start connecting our Instagram and Facebook channels (lib/channels/meta/connect.ts):
 * sends the browser to Facebook's sign-in for the Meta app saved in Settings › Meta app.
 *   GET ?back=/channels/<id>   the page of this app to come back to (default Settings › Meta app)
 *   GET ?json=1                { url } instead of the redirect: the page opens it in a small window of its own
 * Anyone signed in, from a browser: the person who manages the Pages signs in with Facebook.
 */
export async function GET(req: Request) {
  const auth = await requireUser(undefined, { browserOnly: true });
  if (auth.error) return auth.error;
  const u = new URL(req.url);
  // The address the browser used (http://192.168.1.5:3210), where Facebook's answer must come back.
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? u.host;
  const proto = req.headers.get('x-forwarded-proto') ?? u.protocol.replace(/:$/, '');
  try {
    const to = startUrl(`${proto}://${host}`, u.searchParams.get('back'));
    if (u.searchParams.get('json')) return NextResponse.json({ url: to });
    return NextResponse.redirect(to, 302);
  } catch (err) {
    if (u.searchParams.get('json')) return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
    const back = new URL('/settings?tab=meta', `${proto}://${host}`);
    back.searchParams.set('meta_error', err instanceof Error ? err.message : String(err));
    return NextResponse.redirect(back, 302);
  }
}
