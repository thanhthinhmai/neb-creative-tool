import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { staticReferences } from '@/lib/db/schema';
import { notFound, isUuid, staticInBrand } from '@/lib/api/guard';
import { fetchReferenceImage } from '@/lib/static/sources';

/** The library of reference ads (a swipe file), newest first. */
export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ references: [] });
  const references = await db.select().from(staticReferences).where(eq(staticReferences.brandId, brand.id)).orderBy(desc(staticReferences.createdAt)).limit(200);
  return NextResponse.json({ references });
}

/**
 * Keep a reference: { adId, withDesign, name } from a clone (its reference,
 * and with withDesign its design as a proven template), or { link, name } to
 * fetch a new one.
 */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  let values: typeof staticReferences.$inferInsert;
  if (typeof body.adId === 'string') {
    const ad = await staticInBrand(body.adId);
    if (!ad?.referenceUrl) return NextResponse.json({ error: 'That ad has no reference to keep.' }, { status: 400 });
    values = {
      brandId: brand.id,
      name: String(body.name ?? '').trim().slice(0, 120) || (body.withDesign ? `${ad.name} (design)` : `Reference of ${ad.name}`),
      imageUrl: ad.referenceUrl,
      link: ad.referenceLink,
      spec: body.withDesign && ad.spec ? ad.spec : null,
      fromAdId: ad.id,
    };
  } else if (typeof body.link === 'string' && /^https?:\/\//.test(body.link)) {
    try {
      values = { brandId: brand.id, name: String(body.name ?? '').trim().slice(0, 120) || 'Reference ad', imageUrl: await fetchReferenceImage(body.link), link: body.link };
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
    }
  } else {
    return NextResponse.json({ error: 'Give an ad or a link.' }, { status: 400 });
  }
  const [row] = await db.insert(staticReferences).values(values).returning();
  return NextResponse.json({ reference: row }, { status: 201 });
}

export async function DELETE(req: Request) {
  const brand = await currentBrand();
  const id = new URL(req.url).searchParams.get('id');
  if (!brand || !isUuid(id)) return notFound('not found');
  const gone = await db
    .delete(staticReferences)
    .where(and(eq(staticReferences.id, id), eq(staticReferences.brandId, brand.id)))
    .returning({ id: staticReferences.id });
  if (!gone.length) return notFound('not found');
  return NextResponse.json({ ok: true });
}

/** Edit a library entry: { id, name, note, productKind }. */
export async function PATCH(req: Request) {
  const brand = await currentBrand();
  const body = await req.json().catch(() => ({}));
  if (!brand || !isUuid(body?.id)) return notFound('not found');
  const patch: Partial<typeof staticReferences.$inferInsert> = {};
  if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 120);
  for (const k of ['note', 'productKind'] as const) if (typeof body[k] === 'string') patch[k] = body[k].trim().slice(0, 2000) || null;
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
  const [row] = await db
    .update(staticReferences)
    .set(patch)
    .where(and(eq(staticReferences.id, body.id), eq(staticReferences.brandId, brand.id)))
    .returning();
  return row ? NextResponse.json({ reference: row }) : notFound('not found');
}
