import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { channelVideos } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import type { SessionUser } from '@/lib/auth/session';
import { mayChange, NOT_YOURS } from '@/lib/library/creator';
import { getChannelVideo, rescoreChannel, updateVideo } from '@/lib/channels/store';
import { errorResponse, readBody, videoFields } from '@/lib/channels/input';
import { managedOf, runVisible, viewerOf } from '@/lib/channels/access';
import { channelVisible } from '@/lib/channels/rules';
import { releasePost } from '@/lib/channels/targets';

/** The video and its channel, when the channel is one this person may see. */
async function load(id: string, user: SessionUser | null) {
  const brand = await currentBrand();
  const found = brand ? await getChannelVideo(brand.id, id) : null;
  if (!brand || !found) return null;
  const viewer = viewerOf(user);
  if (!channelVisible(viewer, found.channel, await managedOf(viewer))) return null;
  return { brand, ...found };
}

/**
 * Change a video by hand: { runId?, views?, likes?, comments?, publishedAt?, title? }.
 * Numbers typed in become today's numbers. Anyone signed in, like adding a video
 * (Mark as published…): linking an app video is part of filing it. Linking makes
 * that video's tag on this channel published; unlinking puts it back to post.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await currentUser();
  const found = await load(id, user);
  if (!found) return NextResponse.json({ error: 'not found' }, { status: 404 });
  try {
    const patch = videoFields(await readBody(req));
    if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
    if (patch.runId && !(await runVisible(viewerOf(user), patch.runId))) return NextResponse.json({ error: 'That app video is gone — reload the page.' }, { status: 404 });
    return NextResponse.json({ ok: true, video: await updateVideo(found.brand.id, found.video, patch, user?.id ?? null) });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Take a video off the channel's list (with its numbers). A scan finds it again while it is among the latest.
 * An app video's tag that it was linked to goes back to post.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await currentUser();
  const found = await load(id, user);
  if (!found) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(user, found.channel.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  await releasePost(found.video.id);
  await db.delete(channelVideos).where(eq(channelVideos.id, found.video.id));
  await rescoreChannel(found.channel.id);
  return NextResponse.json({ ok: true });
}
