import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { makeScene } from '@/lib/static/scenes';
import { imageProviderFor } from '@/lib/providers';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * A scene photo made from one of the ad's product photos: { from, setting, model }.
 * Takes as long as the image model does (about a minute); the photo joins the
 * ad's photos with its check.
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  const body = await req.json().catch(() => ({}));
  if (!ad.product?.photos.length) return NextResponse.json({ error: 'This ad has no product photos to start from.' }, { status: 409 });
  const model = typeof body.model === 'string' ? body.model : null;
  // A model this process does not know is the caller's mistake, said before anything is paid for.
  try {
    imageProviderFor(model && model !== 'default' ? model : null);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  try {
    const scene = await makeScene({ adId: id, from: Number(body.from) || 0, setting: String(body.setting ?? '').slice(0, 500), model });
    const [updated] = await db.select().from(staticAds).where(eq(staticAds.id, id));
    return NextResponse.json({ ad: updated, scene });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
