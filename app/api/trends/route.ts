import { after, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { listSounds, listTerms, listTrends } from '@/lib/trends/store';
import { listOptions } from '@/lib/trends/http';
import { watchPairs } from '@/lib/sales/watch';
import { salesForTrends } from '@/lib/sales/withTrends';
import { scConfigured } from '@/lib/channels/scrapecreators';

/**
 * Trends (/channels?tab=trends, lib/trends): videos rising in the niche.
 *   GET ?source=all|channels|keywords&days=2|7|30&min=2|3|5|10
 *       items: competitors' outliers and keyword search results of min× their median or more,
 *       posted in the last `days`, best first, each with what was done with it (cloned, offered);
 *       terms: the keywords followed; sounds: the sounds the keywords' results of the last `days`
 *       use most (a sound used by 3 or more is rising);
 *       worthCopying: ids of the items that show a product (Claude looked at the cover; before that, by title), those of a kind of product that sells first;
 *       pairs: up to 3 of those (fewer or none as the scan schedule's `ready` says) with the best seller each suits, ready to clone. Only videos Claude saw all of and found good; with fewer than asked, the next in line are watched after the answer;
 *       keywords: { ideas: names that sell and no keyword covers, stale: keywords of nothing that sells };
 *       selling: whether sales are read (lib/sales), so that Clone can ask which product it is for;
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
      worthCopying: [],
      keywords: { ideas: [], stale: [] },
      pairs: [],
      selling: false,
    });
  const opts = listOptions(new URL(req.url).searchParams);
  const [items, terms] = [await listTrends(brand.id, opts), await listTerms(brand.id)];
  const { pairsShort, ...sales } = await salesForTrends(brand.id, items, terms);
  if (sales.selling && pairsShort) after(() => watchPairs(brand.id, true));
  return NextResponse.json({
    items,
    terms,
    ...sales,
    sounds: await listSounds(brand.id, opts.withinDays),
    searchReady: scConfigured(),
  });
}
