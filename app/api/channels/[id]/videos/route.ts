import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { addVideo, getChannel, listChannelVideos, type VideoSort } from '@/lib/channels/store';
import { errorResponse, readBody, videoFields } from '@/lib/channels/input';

async function load(id: string) {
  const brand = await currentBrand();
  const c = brand ? await getChannel(brand.id, id) : null;
  return brand && c ? { brand, c } : null;
}

/** A channel's videos (?sort=recent|views|score), each with its numbers by day and the app video it is. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const found = await load(id);
  if (!found) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const s = new URL(req.url).searchParams.get('sort');
  const sort: VideoSort = s === 'views' || s === 'score' ? s : 'recent';
  const { c } = found;
  return NextResponse.json({
    channel: { id: c.id, platform: c.platform, kind: c.kind, url: c.url, handle: c.handle, name: c.name, medianViews: c.medianViews, followers: c.followerCount },
    videos: await listChannelVideos(c.id, sort),
  });
}

/**
 * Add a video by its link: { url, runId?, views?, likes?, comments?, publishedAt? }.
 * The video is read first; what the site gives wins, the numbers typed in fill
 * the rest. A video already on the channel is linked and updated, not added twice.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const found = await load(id);
  if (!found) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await readBody(req);
  try {
    const f = videoFields(body);
    const r = await addVideo(found.brand.id, found.c, { ...f, url: String(body.url ?? '') });
    return NextResponse.json({ video: r.video, existed: r.existed, readError: r.readError }, { status: r.existed ? 200 : 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
