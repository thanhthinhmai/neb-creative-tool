import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { videosForRun } from '@/lib/channels/store';
import { runVisible, viewerOf } from '@/lib/channels/access';

/** Where an app video was published (?runId=): its posts on the brand's channels, with their numbers. */
export async function GET(req: Request) {
  const runId = new URL(req.url).searchParams.get('runId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(runId)) return NextResponse.json({ error: 'Give runId (a video id).' }, { status: 400 });
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ videos: [] });
  if (!(await runVisible(viewerOf(await currentUser()), runId))) return NextResponse.json({ videos: [] });
  return NextResponse.json({ videos: await videosForRun(brand.id, runId) });
}
