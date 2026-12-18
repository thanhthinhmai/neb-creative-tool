import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { removeTerm } from '@/lib/trends/store';
import { trendErrorResponse } from '@/lib/trends/http';

/** DELETE: stop following a keyword; the videos only it found go with it. Anyone signed in. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'not found' }, { status: 404 });
  try {
    await removeTerm(brand.id, (await ctx.params).id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return trendErrorResponse(err);
  }
}
