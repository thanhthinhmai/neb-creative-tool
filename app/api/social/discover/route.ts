import { NextResponse } from 'next/server';
import { mostReplayed, scanChannel } from '@/lib/social/discover';

/**
 * Find references worth cloning, by views (lib/social/discover.ts). JSON
 * { channel, max? } → 200 { channel, medianViews, videos: [{ id, url, title, views, durationS, score, outlier }] },
 * best against the channel's median first; or { video } → 200 { replayed: { startS, endS, value, curve } | null },
 * YouTube's most-rewatched stretch. Reads public lists only (no sign-in, nothing downloaded).
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { channel?: unknown; video?: unknown; max?: unknown } | null;
  const channel = typeof body?.channel === 'string' ? body.channel.trim().slice(0, 2000) : '';
  const video = typeof body?.video === 'string' ? body.video.trim().slice(0, 2000) : '';
  if (!channel && !video) return NextResponse.json({ error: 'Paste a channel or profile link (or a video link).' }, { status: 400 });
  try {
    if (channel) return NextResponse.json(await scanChannel(channel, typeof body?.max === 'number' ? body.max : undefined));
    return NextResponse.json({ replayed: await mostReplayed(video) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 422 });
  }
}
