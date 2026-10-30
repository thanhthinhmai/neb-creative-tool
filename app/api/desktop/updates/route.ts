import { NextResponse } from 'next/server';
import { latestReleases } from '@/lib/desktop/releases';

/**
 * The desktop installers this server hands out, newest per system: the /desktop
 * page lists them and the mac app compares its version with them. Any signed-in user.
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({ releases: latestReleases() }, { headers: { 'cache-control': 'no-store' } });
}
