import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { socialTemplates, staticReferences } from '@/lib/db/schema';
import { checkTemplateFit } from '@/lib/templateFit';
import { withIdempotency } from '@/lib/api/idempotency';

/** { kind: 'video' | 'image', id, productName, facts } → does the template suit this product (a warning only). */
async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const productName = String(body.productName ?? '').trim();
  if (!productName) return NextResponse.json({ error: 'Name the product.' }, { status: 400 });
  let template = '';
  if (body.kind === 'image') {
    const [r] = await db
      .select()
      .from(staticReferences)
      .where(and(eq(staticReferences.id, String(body.id)), eq(staticReferences.brandId, brand.id)));
    if (!r) return NextResponse.json({ error: 'not found' }, { status: 404 });
    template = [r.productKind && `Product kind: ${r.productKind}`, `Name: ${r.name}`, r.note && `Note: ${r.note}`].filter(Boolean).join('\n');
  } else {
    const [t] = await db
      .select()
      .from(socialTemplates)
      .where(and(eq(socialTemplates.id, String(body.id)), eq(socialTemplates.brandId, brand.id)));
    if (!t) return NextResponse.json({ error: 'not found' }, { status: 404 });
    template = [t.productKind && `Product kind: ${t.productKind}`, `Example product: ${t.exampleProduct}`, t.description && `About: ${t.description}`]
      .filter(Boolean)
      .join('\n');
  }
  try {
    return NextResponse.json({ fit: await checkTemplateFit({ template, productName, facts: typeof body.facts === 'string' ? body.facts : null }) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
