import { NextResponse } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { staticReferences } from '@/lib/db/schema';
import { startBatch } from '@/lib/static/clone';
import { isLanguage } from '@/lib/static/language';
import { sizeOf } from '@/lib/static/compose';
import { withIdempotency } from '@/lib/api/idempotency';

const MAX = 12;

/**
 * Clone many at once: { references: [links], libraryIds: [ids], products: [links], example }.
 * Every reference × every product becomes its own clone, queued and made one
 * after another; the list shows them as they finish.
 */
async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const isLink = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\/\S+$/.test(v.trim());
  const links = (Array.isArray(body.references) ? body.references : []).filter(isLink).map((v: string) => v.trim());
  const products = (Array.isArray(body.products) ? body.products : []).filter(isLink).map((v: string) => v.trim());
  const libraryIds = (Array.isArray(body.libraryIds) ? body.libraryIds : []).filter((v: unknown): v is string => typeof v === 'string');
  const library = libraryIds.length
    ? await db.select().from(staticReferences).where(and(eq(staticReferences.brandId, brand.id), inArray(staticReferences.id, libraryIds)))
    : [];
  const references = [
    ...links.map((link: string) => ({ link })),
    ...library.map((ref) => ({ link: ref.link, imageUrl: ref.imageUrl, baseSpec: ref.spec, templateKind: [ref.productKind && `Product kind: ${ref.productKind}`, `Name: ${ref.name}`, ref.note && `Note: ${ref.note}`].filter(Boolean).join('\n') })),
  ];
  if (!references.length) return NextResponse.json({ error: 'Add at least one reference ad.' }, { status: 400 });
  if (!products.length) return NextResponse.json({ error: 'Add at least one product link.' }, { status: 400 });
  if (references.length * products.length > MAX) {
    return NextResponse.json({ error: `That is ${references.length * products.length} ads — at most ${MAX} per batch.` }, { status: 400 });
  }
  for (const r of library) await db.update(staticReferences).set({ uses: sql`${staticReferences.uses} + ${products.length}` }).where(eq(staticReferences.id, r.id));
  const ids = await startBatch({
    brandId: brand.id,
    references,
    products,
    example: typeof body.example === 'string' ? body.example : null,
    language: isLanguage(body.language) && body.language !== 'en' ? body.language : null,
    sizes: Array.isArray(body.sizes) ? body.sizes.filter((x: unknown): x is string => typeof x === 'string' && Boolean(sizeOf(x))) : null,
    headlineIdeas: Array.isArray(body.headlines) ? body.headlines.filter((x: unknown): x is string => typeof x === 'string' && Boolean(x.trim())).slice(0, 12) : null,
  });
  return NextResponse.json({ ids }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
