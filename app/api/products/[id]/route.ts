import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { deleteProduct, keepFacts, ProductError, updateProduct } from '@/lib/products/store';

/**
 * One product of the library. Anyone signed in.
 *   PATCH   { productName?, link?, facts?, tags?, photos? }
 *           with factsWere (the facts before the edit, on a video): only the lines changed since are changed here
 *   DELETE  remove it (schedules that picked it keep its name and link)
 */

async function handle(req: Request, ctx: { params: Promise<{ id: string }> }, what: 'patch' | 'delete') {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const { id } = await ctx.params;
  try {
    if (what === 'delete') {
      await deleteProduct(brand.id, id);
      return NextResponse.json({ ok: true });
    }
    const body = (await req.json().catch(() => ({}))) ?? {};
    if (typeof body.factsWere === 'string' && typeof body.facts === 'string') {
      return NextResponse.json({ product: await keepFacts(brand.id, id, body.factsWere, body.facts) });
    }
    return NextResponse.json({ product: await updateProduct(brand.id, id, body) });
  } catch (err) {
    if (err instanceof ProductError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}

export const PATCH = (req: Request, ctx: { params: Promise<{ id: string }> }) => handle(req, ctx, 'patch');
export const DELETE = (req: Request, ctx: { params: Promise<{ id: string }> }) => handle(req, ctx, 'delete');
