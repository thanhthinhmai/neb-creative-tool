import { salesView, syncAll } from '@/lib/sales/store';
import { withBrand } from '@/lib/sales/http';

export const maxDuration = 300;

/** POST: read the connected shops (Shopify, the own order system) now (read only). Owner. */
export const POST = () =>
  withBrand('owner', async (brandId) => {
    await syncAll(brandId);
    return salesView(brandId, true);
  });
