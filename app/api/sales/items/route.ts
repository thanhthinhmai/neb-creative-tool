import { hideItems, linkItems, toLibrary } from '@/lib/sales/store';
import { cloneForSale } from '@/lib/sales/clone';
import { ProductError } from '@/lib/products/store';
import { withBrand } from '@/lib/sales/http';

/**
 * POST { action, itemIds }: one product of the list (itemIds as GET /api/sales gives them). Anyone signed in.
 *   hide / show             not suggested for two weeks, or again
 *   link { productId }      which library product it is (null: none)
 *   library { link? }       its library product, added when missing → { productId }
 *   clone { videoLink, link? }  a clone of that video for it, started now → { batchId }
 */
export const POST = (req: Request) =>
  withBrand(undefined, async (brandId, user) => {
    const b = ((await req.json().catch(() => null)) ?? {}) as { action?: string; itemIds?: unknown; productId?: unknown; link?: unknown; videoLink?: unknown };
    if (b.action === 'hide' || b.action === 'show') await hideItems(brandId, b.itemIds, b.action === 'hide');
    else if (b.action === 'link') await linkItems(brandId, b.itemIds, b.productId ?? null);
    else if (b.action === 'library') return { productId: await toLibrary(brandId, b.itemIds, b.link, user.id) };
    else if (b.action === 'clone') return cloneForSale(brandId, b.itemIds, b.videoLink, b.link, user.id);
    else throw new ProductError(400, 'unknown action');
    return { ok: true };
  });
