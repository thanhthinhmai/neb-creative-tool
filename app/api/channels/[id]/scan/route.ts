import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { scanChannelNow } from '@/lib/channels/store';
import { viewerOf, visibleChannel } from '@/lib/channels/access';

// A YouTube channel's Shorts are read one by one: a scan can take a minute or two.
export const maxDuration = 300;

/** Scan a channel now and answer with what was found (422 with the reason when it could not be read). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const c = brand ? await visibleChannel(brand.id, id, viewerOf(await currentUser())) : null;
  if (!c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const r = await scanChannelNow(c.id);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
  return NextResponse.json(r);
}
