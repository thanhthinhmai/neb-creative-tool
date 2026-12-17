import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { listChannels } from '@/lib/channels/store';
import { clearMeta, publicMeta, recheckMeta, saveMeta } from '@/lib/channels/meta/settings';
import { publicConnections, REDIRECT_URL, removeConnection, sourceFor } from '@/lib/channels/meta/connect';

/**
 * The Meta app our Instagram and Facebook channels connect through, and the
 * Facebook accounts connected with it (Settings › Meta app,
 * lib/channels/meta/settings.ts and connect.ts). Owner only, and only from a
 * signed-in browser. Neither the App Secret nor a token ever comes back.
 *   GET                                             the app (masked), its last check, the redirect URL to register,
 *                                                   the connections and which of our channels each one reads
 *   POST { action: 'save', appId?, appSecret? }     save and check with Meta; an empty field keeps the saved value
 *   POST { action: 'check' }                        check the saved pair again
 *   POST { action: 'clear' }                        forget the app
 *   POST { action: 'disconnect', fbUserId }         forget one Facebook account's connection
 */

async function view() {
  const brand = await currentBrand();
  const ours = brand ? (await listChannels(brand.id)).filter((c) => c.platform === 'instagram' || c.platform === 'facebook') : [];
  return {
    ...publicMeta(),
    redirectUrl: REDIRECT_URL(),
    connections: publicConnections(),
    channels: ours.map((c) => {
      const src = sourceFor(c);
      return { id: c.id, platform: c.platform, handle: c.handle, name: c.name, kind: c.kind, via: src ? (src.kind === 'instagram' ? `@${src.ig.username}` : src.page.name) : null };
    }),
  };
}

export async function GET() {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  return NextResponse.json(await view());
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'save') {
      await saveMeta({
        appId: typeof body.appId === 'string' ? body.appId : undefined,
        appSecret: typeof body.appSecret === 'string' ? body.appSecret : undefined,
      });
    } else if (body?.action === 'check') await recheckMeta();
    else if (body?.action === 'clear') clearMeta();
    else if (body?.action === 'disconnect' && typeof body.fbUserId === 'string') removeConnection(body.fbUserId);
    else return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    return NextResponse.json(await view());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
