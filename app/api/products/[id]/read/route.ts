import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { listProducts, withOwn } from '@/lib/products/store';
import { fetchProduct } from '@/lib/static/sources';

/**
 * POST: read a library product's page now, to fill in Create (/create?product=<id>).
 * → { name, facts, photos }: the library's own name and facts first, up to 10 photos stored here, its own ones among them.
 * Anyone signed in.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  const { id } = await ctx.params;
  const p = brand && (await listProducts(brand.id)).find((x) => x.id === id);
  if (!p) return NextResponse.json({ error: 'That product is not in the library.' }, { status: 404 });
  try {
    const page = await fetchProduct(p.link);
    return NextResponse.json({ name: p.productName || page.title, facts: [p.facts, page.facts].filter(Boolean).join('\n').slice(0, 4000), photos: withOwn(page.photos, p.photos) });
  } catch (err) {
    // Its page cannot be read now: its own photos are enough to go on.
    if (p.photos.length) return NextResponse.json({ name: p.productName, facts: p.facts, photos: p.photos });
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
