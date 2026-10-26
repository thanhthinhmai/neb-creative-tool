import { eq } from 'drizzle-orm';
import { db } from '../db';
import { brands } from '../db/schema';
import type { BrandKit } from './compose';

/** The brand's kit (logo, colours, fonts), or null when it has none yet. */
export async function brandKit(brandId: string): Promise<BrandKit | null> {
  const [b] = await db.select({ kit: brands.kit }).from(brands).where(eq(brands.id, brandId));
  return b?.kit ?? null;
}
