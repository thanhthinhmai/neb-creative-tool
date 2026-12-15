import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs } from '@/lib/db/schema';
import { currentBrand } from '@/lib/db/brand';
import { isUuid, requestViewer } from '@/lib/api/guard';
import { visibleRunIds } from '@/lib/channels/access';
import { variantCounts } from '@/lib/social/variants';

/**
 * For the library cards: which of these videos belong to an A/B hook test, their letter and the test's size. GET ?ids=a,b,c
 * Only videos of the current brand are looked up; any other id is left out of the answer, like a video with no test.
 */
export async function GET(req: Request) {
  const ids = (new URL(req.url).searchParams.get('ids') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(isUuid)
    .slice(0, 100);
  const brand = await currentBrand();
  if (!ids.length || !brand) return NextResponse.json({ variants: {} });
  const own = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(inArray(runs.id, ids), eq(runs.brandId, brand.id)));
  return NextResponse.json({ variants: await variantCounts(await visibleRunIds(await requestViewer(), own.map((r) => r.id))) });
}
