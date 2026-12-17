import { NextResponse } from 'next/server';
import { finish, sourceFor } from '@/lib/channels/meta/connect';
import { currentBrand } from '@/lib/db/brand';
import { listChannels, scanChannelNow } from '@/lib/channels/store';

/**
 * Facebook's answer after the sign-in, forwarded by the page on the license VPS
 * (deploy/license/meta-callback.html): ?code=…&state=… or ?error=…. Saves the
 * connection, starts a scan of our channels it covers, and goes back to the page
 * the sign-in started from with ?meta=connected or ?meta_error=<why>.
 *
 * No app session is needed here: the sign-in runs in a window of its own (the
 * desktop app gives it a session that is never saved), and what proves the
 * answer belongs to a Connect pressed here is the state's one-time nonce, made
 * by GET /api/channels/meta/connect for a signed-in person, kept in this
 * process, used once, 15 minutes at most.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? u.host;
  const proto = req.headers.get('x-forwarded-proto') ?? u.protocol.replace(/:$/, '');
  const r = await finish(u.searchParams.get('code'), u.searchParams.get('state'), u.searchParams.get('error_reason') ?? u.searchParams.get('error'));
  const back = new URL(r.back, `${proto}://${host}`);
  if (r.error) back.searchParams.set('meta_error', r.error);
  else {
    back.searchParams.set('meta', 'connected');
    // Read the channels this connection covers now, not at the next daily scan.
    const brand = await currentBrand();
    if (brand) {
      const ours = (await listChannels(brand.id)).filter((c) => (c.platform === 'instagram' || c.platform === 'facebook') && sourceFor(c));
      for (const c of ours) void scanChannelNow(c.id).catch(() => {});
    }
  }
  return NextResponse.redirect(back, 302);
}
