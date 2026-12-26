import { ProductError } from '@/lib/products/store';
import { runInBrand } from '@/lib/api/guard';
import { withBrand } from '@/lib/sales/http';
import { videoSales } from '@/lib/sales/store';

/**
 * GET: the product link to post with a video, tagged so that its orders are known, one for each
 * site → links; and the orders of the last 30 days it brought → orders. Both empty when no order
 * system tells where buyers came from. Anyone who may see the video.
 */
export const GET = (_req: Request, ctx: { params: Promise<{ runId: string }> }) =>
  withBrand(undefined, async (brandId) => {
    const { runId } = await ctx.params;
    if (!(await runInBrand(runId))) throw new ProductError(404, 'Not found.');
    return videoSales(brandId, runId);
  });
