import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { withSpecDefaults } from '@/lib/static/compose';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { removeExports } from '@/lib/static/render';
import { allFiles } from '@/lib/static/versions';
import { isLanguage } from '@/lib/static/language';
import { sizeOf } from '@/lib/static/compose';
import { reapStale } from '@/lib/static/clone';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const first = await staticInBrand((await ctx.params).id);
  if (first?.status === 'working') await reapStale(first.brandId);
  const ad = first?.status === 'working' ? await staticInBrand(first.id) : first;
  if (!ad) return notFound('not found');
  return NextResponse.json({ ad });
}

/**
 * Edits: the overlay's words and look ({ layout }), a clone's design
 * ({ spec }), the name, or what is true of the product ({ product: { title, facts } }),
 * the language of its words ({ language }), the sizes it renders at ({ sizes: ["1:1", "300x250", "custom:1200x1200"] }).
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  const body = await req.json().catch(() => ({}));
  const patch: Record<string, unknown> = { updatedAt: new Date() };
  if (body.layout && typeof body.layout === 'object') patch.layout = body.layout;
  // A cloned ad's design (lib/static/compose.ts CompositeSpec), completed with defaults.
  if (body.spec && typeof body.spec === 'object') patch.spec = withSpecDefaults(body.spec);
  if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 160);
  if (body.language === null || isLanguage(body.language)) patch.language = body.language === 'en' ? null : body.language;
  if (Array.isArray(body.sizes)) {
    const sizes = [...new Set(body.sizes.filter((x: unknown): x is string => typeof x === 'string' && Boolean(sizeOf(x))))].slice(0, 16);
    if (!sizes.length) return NextResponse.json({ error: 'Pick at least one size.' }, { status: 400 });
    patch.sizes = sizes;
  }
  if (body.product && typeof body.product === 'object') {
    patch.product = {
      ...(ad.product ?? { photos: [] }),
      title: String(body.product.title ?? ad.product?.title ?? ad.name).slice(0, 200),
      facts: String(body.product.facts ?? ad.product?.facts ?? '').slice(0, 6000),
      photos: ad.product?.photos ?? [],
      ...(typeof body.product.example === 'string' ? { example: body.product.example.trim().slice(0, 300) } : ad.product?.example ? { example: ad.product.example } : {}),
      ...(ad.product?.scenes ? { scenes: ad.product.scenes } : {}),
    };
  }
  const [updated] = await db.update(staticAds).set(patch).where(eq(staticAds.id, id)).returning();
  return NextResponse.json({ ad: updated });
}

/** Delete the ad and its exported files — current and earlier versions (each is its own; nothing else uses them). */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  if (ad.status === 'working') return NextResponse.json({ error: 'It is still being made — delete it once it finishes.' }, { status: 409 });
  await db.delete(staticAds).where(eq(staticAds.id, id));
  await removeExports(allFiles(ad));
  return NextResponse.json({ ok: true });
}
