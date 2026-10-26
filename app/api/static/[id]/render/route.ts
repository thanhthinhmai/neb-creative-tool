import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { renderAndCheck } from '@/lib/static/clone';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/** A cloned ad's sizes rendered again from its current design (after edits); the old files go, the check reruns. */
async function postHandler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  if (ad.kind !== 'composite' || !ad.spec || !ad.product) return NextResponse.json({ error: 'This ad has no design to render.' }, { status: 400 });
  try {
    await renderAndCheck(id);
    const [updated] = await db.select().from(staticAds).where(eq(staticAds.id, id));
    return NextResponse.json({ ad: updated });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
