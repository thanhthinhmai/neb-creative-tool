import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { clearOwn, publicOwn, recheckOwn, saveLinkExtra, saveOwn } from '@/lib/sales/ownSystem';
import { clearShopify, publicShopify, recheckShopify, saveShopify } from '@/lib/sales/shopify';

const view = () => ({ shopify: publicShopify(), own: publicOwn() });

/**
 * Where sales are read from (Settings › Sales): a Shopify store (lib/sales/shopify.ts)
 * and the person's own order system (lib/sales/ownSystem.ts), the latter with `source: 'own'`.
 * Owner only, and only from a signed-in browser. The secret never comes back.
 *   GET                                                         the store, its key (masked), the last check
 *   POST { action: 'save', shop, clientId, clientSecret | token }  save and check
 *   POST { source: 'own', action: 'save', address, apiKey }      save and check
 *   POST { source: 'own', action: 'link', linkExtra }            what is added to the product links of videos ("ref=anna")
 *   POST { action: 'check' }                                    check again
 *   POST { action: 'clear' }                                    forget the key (numbers read stay)
 */
export async function GET() {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  return NextResponse.json(view());
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const b = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const s = (k: string) => (typeof b[k] === 'string' ? (b[k] as string) : undefined);
  try {
    const own = b.source === 'own';
    if (b.action === 'save' && own) await saveOwn({ address: s('address'), apiKey: s('apiKey') });
    else if (b.action === 'link' && own) saveLinkExtra(b.linkExtra);
    else if (b.action === 'check' && own) await recheckOwn();
    else if (b.action === 'clear' && own) clearOwn();
    else if (b.action === 'save') await saveShopify({ shop: s('shop'), clientId: s('clientId'), clientSecret: s('clientSecret'), token: s('token') });
    else if (b.action === 'check') await recheckShopify();
    else if (b.action === 'clear') clearShopify();
    else return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    return NextResponse.json(view());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
