/** Create a brand and grant it credits. Run: npm run seed */
import { db, pool } from '../lib/db';
import { brands } from '../lib/db/schema';
import * as credits from '../lib/db/credits';

async function main() {
  const existing = await db.select().from(brands).limit(1);
  if (existing.length) {
    console.log(
      `Brand "${existing[0].name}" already exists — balance ${await credits.balance(existing[0].id)} credits`,
    );
    return;
  }

  const [brand] = await db
    .insert(brands)
    .values({ name: 'Primal Queen', slug: 'primal-queen' })
    .returning();

  await credits.grant({ brandId: brand.id, amount: 500, reason: 'seed grant' });
  console.log(`Created brand "${brand.name}" with 500 credits (id ${brand.id})`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
