import { after, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { addTerm, listTerms, scanTermNow } from '@/lib/trends/store';
import { readJson, trendErrorResponse } from '@/lib/trends/http';
import { scConfigured } from '@/lib/channels/scrapecreators';

/**
 * Keywords followed on Trends.
 *   GET   the list, each with where it is searched, its last search and how many videos it found.
 *   POST  { term, platforms? }: follow a word or #hashtag ("tiktok" | "instagram" | "youtube"; none = all three).
 *         Its first search starts after the answer (one ScrapeCreators credit per platform). Anyone signed in.
 */
export async function GET() {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  return NextResponse.json({ terms: brand ? await listTerms(brand.id) : [] });
}

export async function POST(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  if (!scConfigured())
    return NextResponse.json(
      {
        error: 'Keywords are searched through ScrapeCreators: save its API key in Settings › ScrapeCreators first.',
      },
      { status: 400 },
    );
  const body = await readJson(req);
  try {
    const t = await addTerm(brand.id, body.term, body.platforms, auth.user.id);
    after(() => scanTermNow(t.id));
    return NextResponse.json({ id: t.id, term: t.term }, { status: 201 });
  } catch (err) {
    return trendErrorResponse(err);
  }
}
