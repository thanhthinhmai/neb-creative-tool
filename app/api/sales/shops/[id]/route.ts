import { removeShop } from '@/lib/sales/store';
import { withBrand } from '@/lib/sales/http';

/** DELETE: forget a shop's sales numbers. Library products stay. Owner. */
export const DELETE = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  withBrand('owner', async (brandId) => {
    await removeShop(brandId, (await ctx.params).id);
    return { ok: true };
  });
