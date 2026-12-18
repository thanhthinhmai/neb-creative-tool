import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { listSounds, listTerms, listTrends } from '@/lib/trends/store';
import { listOptions } from '@/lib/trends/http';
import { scConfigured } from '@/lib/channels/scrapecreators';

/**
 * Trends (/channels?tab=trends, lib/trends): videos rising in the niche.
 *   GET ?source=all|channels|keywords&days=2|7|30&min=2|3|5|10
 *       items: competitors' outliers and keyword search results of min× their median or more,
 *       posted in the last `days`, best first, each with what was done with it (cloned, offered);
 *       terms: the keywords followed; sounds: the sounds the keywords' results of the last `days`
 *       use most (a sound used by 3 or more is rising);
 *       searchReady: whether a ScrapeCreators key is saved (keywords and sounds need one).
 *       Anyone signed in.
 */
export async function GET(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand)
    return NextResponse.json({
      items: [],
      terms: [],
      sounds: [],
      searchReady: scConfigured(),
    });
  const opts = listOptions(new URL(req.url).searchParams);
  return NextResponse.json({
    items: await listTrends(brand.id, opts),
    terms: await listTerms(brand.id),
    sounds: await listSounds(brand.id, opts.withinDays),
    searchReady: scConfigured(),
  });
}
