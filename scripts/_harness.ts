import { eq, sql } from 'drizzle-orm';
import { db } from '../lib/db';
import { brands } from '../lib/db/schema';
import * as credits from '../lib/db/credits';

/**
 * The brand every test runs against.
 *
 * Tests used to grab `the first brand in the database`, which in practice meant
 * the user's real brand. That was not merely untidy — `e2e-flo` deletes the
 * brand_brief before seeding its own stub, so every run of the test suite wiped
 * the real Brand Brief and replaced it with 84 characters of fixture. Every
 * skill reads that document, so the whole product quietly got worse each time
 * anyone ran the tests.
 *
 * Tests now get their own brand. It persists between runs (so `e2e:editor` can
 * find the run `e2e` produced) but is invisible to the app, and
 * `npm run clean:test` removes it and everything it owns.
 */
export const HARNESS_SLUG = 'e2e-harness';
const CREDIT_FLOOR = 200;

export async function testBrand(): Promise<{ id: string; name: string; slug: string }> {
  const [existing] = await db.select().from(brands).where(eq(brands.slug, HARNESS_SLUG));

  const brand =
    existing ??
    (
      await db
        .insert(brands)
        .values({ name: 'E2E Harness', slug: HARNESS_SLUG })
        .returning()
    )[0];

  // Top up rather than reset, so a single run's spend is still measurable.
  const balance = await credits.balance(brand.id);
  if (balance < CREDIT_FLOOR) {
    await credits.grant({
      brandId: brand.id,
      amount: CREDIT_FLOOR - balance,
      reason: 'harness top-up',
    });
  }

  return brand;
}

/** Delete the harness brand and everything cascading from it. */
export async function dropTestBrand(): Promise<number> {
  const result = await db.delete(brands).where(eq(brands.slug, HARNESS_SLUG));
  return result.rowCount ?? 0;
}

/**
 * Rows a previous, badly-scoped test run left inside a real brand.
 * Matched by the titles the harness used, never by anything a human would type.
 */
export const JUNK_TITLE_PATTERNS = ['[MOCK]%', 'Mock output for %', 'e2e image', 'e2e %'];

export const junkTitleClause = sql`(${sql.join(
  JUNK_TITLE_PATTERNS.map((p) => sql`title LIKE ${p}`),
  sql` OR `,
)})`;
