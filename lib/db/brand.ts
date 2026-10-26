import { ne } from 'drizzle-orm';
import { db } from './index';
import { brands } from './schema';

/**
 * The brand every request acts on.
 *
 * Single-tenant for now; the brand switcher in the sidebar becomes a session
 * value once auth exists. Shared rather than copied per route so the harness
 * guard below cannot drift: the e2e suite owns its own brand and the app must
 * never adopt it, or a test run would write into real work.
 */
export async function currentBrand() {
  const [brand] = await db
    .select()
    .from(brands)
    .where(ne(brands.slug, 'e2e-harness'))
    .orderBy(brands.createdAt)
    .limit(1);
  return brand ?? null;
}
