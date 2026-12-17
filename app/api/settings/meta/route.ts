import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { clearMeta, publicMeta, recheckMeta, saveMeta } from '@/lib/channels/meta/settings';

/**
 * The Meta app our Instagram and Facebook channels connect through
 * (Settings › Meta app, lib/channels/meta/settings.ts). Owner only, and only
 * from a signed-in browser. The App Secret never comes back, only its last 4.
 *   GET                                             the saved app (masked) and its last check
 *   POST { action: 'save', appId?, appSecret? }     save and check with Meta; an empty field keeps the saved value
 *   POST { action: 'check' }                        check the saved pair again
 *   POST { action: 'clear' }                        forget the app
 */

export async function GET() {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  return NextResponse.json(publicMeta());
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'save') {
      return NextResponse.json(
        await saveMeta({
          appId: typeof body.appId === 'string' ? body.appId : undefined,
          appSecret: typeof body.appSecret === 'string' ? body.appSecret : undefined,
        }),
      );
    }
    if (body?.action === 'check') return NextResponse.json(await recheckMeta());
    if (body?.action === 'clear') return NextResponse.json(clearMeta());
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
