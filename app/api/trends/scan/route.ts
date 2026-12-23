import { after, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { watchPairs } from '@/lib/sales/watch';
import { lookAtNew } from '@/lib/trends/look';
import { listTerms, scanAllTerms } from '@/lib/trends/store';
import { scConfigured } from '@/lib/channels/scrapecreators';

/**
 * POST: search every keyword again, after the answer (a ScrapeCreators credit
 * per keyword per platform). The list fills in over a minute or two. Anyone signed in.
 */
export async function POST() {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  if (!scConfigured())
    return NextResponse.json(
      {
        error: 'Save a ScrapeCreators API key in Settings › ScrapeCreators first.',
      },
      { status: 400 },
    );
  const terms = await listTerms(brand.id);
  after(async () => {
    await scanAllTerms(brand.id);
    await lookAtNew(brand.id);
    await watchPairs(brand.id);
  });
  return NextResponse.json(
    {
      terms: terms.length,
      requests: terms.reduce((n, t) => n + t.platforms.length, 0),
    },
    { status: 202 },
  );
}
