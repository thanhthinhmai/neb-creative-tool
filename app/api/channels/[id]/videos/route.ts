import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { addVideo, getChannel, listChannelVideos, type VideoSort } from '@/lib/channels/store';
import { errorResponse, readBody, videoFields } from '@/lib/channels/input';
import { runVisible, viewerOf, visibleChannel } from '@/lib/channels/access';

/** A channel's videos (?sort=recent|views|score), each with its numbers by day and the app video it is. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const c = brand ? await visibleChannel(brand.id, id, viewerOf(await currentUser())) : null;
  if (!c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const s = new URL(req.url).searchParams.get('sort');
  const sort: VideoSort = s === 'views' || s === 'score' ? s : 'recent';
  return NextResponse.json({
    channel: { id: c.id, platform: c.platform, kind: c.kind, url: c.url, handle: c.handle, name: c.name, medianViews: c.medianViews, followers: c.followerCount },
    videos: await listChannelVideos(c.id, sort),
  });
}

/**
 * Add a video by its link: { url, runId?, views?, likes?, comments?, publishedAt? }.
 * The video is read first; what the site gives wins, the numbers typed in fill
 * the rest. A video already on the channel is linked and updated, not added twice.
 * With runId (Mark as published…, Mark as posted…) the app video's tag on this
 * channel becomes published, made if it was not tagged here. Anyone signed in may
 * file a post on any of our channels (as anyone may tag), but only for a video they can see.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const c = brand ? await getChannel(brand.id, id) : null;
  if (!brand || !c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const user = await currentUser();
  const body = await readBody(req);
  try {
    const f = videoFields(body);
    if (f.runId && !(await runVisible(viewerOf(user), f.runId))) return NextResponse.json({ error: 'That app video is gone — reload the page.' }, { status: 404 });
    const r = await addVideo(brand.id, c, { ...f, url: String(body.url ?? ''), createdBy: user?.id ?? null });
    return NextResponse.json({ video: r.video, existed: r.existed, readError: r.readError }, { status: r.existed ? 200 : 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
