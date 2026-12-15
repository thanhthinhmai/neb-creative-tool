import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { getChannelVideo, refreshVideo } from '@/lib/channels/store';
import { managedOf, viewerOf } from '@/lib/channels/access';
import { channelVisible } from '@/lib/channels/rules';

/** Read one video's numbers again from the site; 422 with the reason when it cannot (the numbers stay as they were). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const found = brand ? await getChannelVideo(brand.id, id) : null;
  const viewer = viewerOf(await currentUser());
  if (!found || !channelVisible(viewer, found.channel, await managedOf(viewer))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const r = await refreshVideo(found.video);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
  return NextResponse.json({ ok: true, video: r.video });
}
