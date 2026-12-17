import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { listChannels } from '@/lib/channels/store';
import { clearSc, publicSc, recheckSc, saveSc } from '@/lib/channels/scrapecreators';

/**
 * The ScrapeCreators API key (Settings › ScrapeCreators, lib/channels/scrapecreators.ts)
 * that reads public Instagram and Facebook profiles Meta's API does not give us.
 * Owner only, and only from a signed-in browser. The key never comes back.
 *   GET                              the key (masked), its last check, credits left, and the channels it reads
 *   POST { action: 'save', apiKey }  save and check (free: the credit balance)
 *   POST { action: 'check' }         check the saved key again
 *   POST { action: 'clear' }         forget the key
 */

async function view() {
  const brand = await currentBrand();
  const list = brand ? await listChannels(brand.id) : [];
  return {
    ...publicSc(),
    channels: list.filter((c) => c.reads === 'scrapecreators').map((c) => ({ id: c.id, platform: c.platform, handle: c.handle, name: c.name, kind: c.kind })),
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
    if (body?.action === 'save') await saveSc({ apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined });
    else if (body?.action === 'check') await recheckSc();
    else if (body?.action === 'clear') clearSc();
    else return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    return NextResponse.json(await view());
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
