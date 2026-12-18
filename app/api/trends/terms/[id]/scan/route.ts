import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { trendTerms } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { scanTermNow } from '@/lib/trends/store';

export const maxDuration = 300;

/** POST: search one keyword now (one ScrapeCreators credit per platform); answers with what it found. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  const id = (await ctx.params).id;
  if (!brand || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const [t] = await db
    .select({ id: trendTerms.id })
    .from(trendTerms)
    .where(and(eq(trendTerms.id, id), eq(trendTerms.brandId, brand.id)));
  if (!t) return NextResponse.json({ error: 'That keyword is gone.' }, { status: 404 });
  const r = await scanTermNow(t.id);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
  return NextResponse.json(r);
}
