import { salesView } from '@/lib/sales/store';
import { withBrand } from '@/lib/sales/http';

/**
 * What sells (/products?tab=sales, lib/sales): each product's last 7 full days
 * against its usual week, its group and whether a video is suggested. Anyone
 * signed in; revenue only for the owner.
 */
export const GET = () => withBrand(undefined, (brandId, user) => salesView(brandId, user.role === 'owner'));
