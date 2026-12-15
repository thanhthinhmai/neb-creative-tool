import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { viewerOf, visibleChannel } from '@/lib/channels/access';
import { toPost } from '@/lib/channels/targets';

/**
 * One of our channels' To post list: the videos tagged to it and not posted yet
 * (planned first, by planned time; then skipped), with caption, hashtags and planned time.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const c = brand ? await visibleChannel(brand.id, id, viewerOf(await currentUser())) : null;
  if (!c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (c.kind !== 'own') return NextResponse.json({ items: [] });
  return NextResponse.json({ items: await toPost(c.id) });
}
