import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { createProduct, listProducts, ProductError } from '@/lib/products/store';

/**
 * The product library (/products, lib/products): products kept once and picked in
 * schedules and in Batch. Anyone signed in.
 *   GET   every product of the brand
 *   POST  { productName?, link, facts?, tags?, photos? }: add one (tags: a list, or words split by commas;
 *         photos: addresses POST /api/products/photos gave)
 */

export async function GET() {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  return NextResponse.json({ products: brand ? await listProducts(brand.id) : [] });
}

export async function POST(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  try {
    const product = await createProduct(brand.id, (await req.json().catch(() => ({}))) ?? {}, auth.user.id);
    return NextResponse.json({ product }, { status: 201 });
  } catch (err) {
    if (err instanceof ProductError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
