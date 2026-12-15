import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { viewerOf } from '@/lib/channels/access';
import { readRange } from '@/lib/channels/report';
import { channelReport } from '@/lib/channels/reportData';

/**
 * How our channels did over the last 7, 30 or 90 days (/channels/report):
 *   GET ?days=7|30|90 (default 30)
 * views gained per channel per week (from the daily stats rows), posts and their
 * median views, the top posts, and the posts linked to app videos by ad kind,
 * template and product. A member gets the channels they manage.
 */
export async function GET(req: Request) {
  const brand = await currentBrand();
  const days = readRange(new URL(req.url).searchParams.get('days'));
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  return NextResponse.json(await channelReport(brand.id, viewerOf(await currentUser()), days));
}
