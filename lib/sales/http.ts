import { NextResponse } from 'next/server';
import { requireUser } from '../auth/server';
import { currentBrand } from '../db/brand';
import { ProductError } from '../products/store';

/** A sales route: the person and the brand, and a ProductError as its answer. */
export async function withBrand(role: 'owner' | undefined, run: (brandId: string, user: { id: string; role: string }) => Promise<unknown>) {
  const auth = role ? await requireUser(role) : await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  try {
    return NextResponse.json(await run(brand.id, auth.user));
  } catch (err) {
    if (err instanceof ProductError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
