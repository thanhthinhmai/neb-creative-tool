import { eq } from 'drizzle-orm';
import { db } from '../db';
import { currentBrand } from '../db/brand';
import { staticAds } from '../db/schema';
import { isUuid } from '../api/guard';

/** The static ad when it belongs to the current brand; null otherwise (or for anything that is not an id). */
export async function ownAd(id: string) {
  if (!isUuid(id)) return null;
  const brand = await currentBrand();
  const [ad] = await db.select().from(staticAds).where(eq(staticAds.id, id));
  return ad && ad.brandId === brand?.id ? ad : null;
}
