import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { channelVideos } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange, NOT_YOURS } from '@/lib/library/creator';
import { getChannelVideo, rescoreChannel, updateVideo } from '@/lib/channels/store';
import { errorResponse, readBody, videoFields } from '@/lib/channels/input';

async function load(id: string) {
  const brand = await currentBrand();
  const found = brand ? await getChannelVideo(brand.id, id) : null;
  return brand && found ? { brand, ...found } : null;
}

/**
 * Change a video by hand: { runId?, views?, likes?, comments?, publishedAt?, title? }.
 * Numbers typed in become today's numbers. Anyone signed in, like adding a video
 * (Mark as published…): linking an app video is part of filing it.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const found = await load(id);
  if (!found) return NextResponse.json({ error: 'not found' }, { status: 404 });
  try {
    const patch = videoFields(await readBody(req));
    if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
    return NextResponse.json({ ok: true, video: await updateVideo(found.brand.id, found.video, patch) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Take a video off the channel's list (with its numbers). A scan finds it again while it is among the latest. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const found = await load(id);
  if (!found) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), found.channel.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  await db.delete(channelVideos).where(eq(channelVideos.id, found.video.id));
  await rescoreChannel(found.channel.id);
  return NextResponse.json({ ok: true });
}
