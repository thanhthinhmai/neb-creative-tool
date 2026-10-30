/**
 * npm run db:migrate — bring DATABASE_URL up to the schema (lib/db/migrate.ts),
 * dumping it first when something changes. Replaces `npm run db:push` for
 * installs that hold real data; push stays for trying a schema change locally.
 *   --without-backup   go on when the dump fails
 */
import { backupDb } from '../lib/backup/db';
import { ensureBrand } from '../lib/db/brand';
import { migrateDb } from '../lib/db/migrate';

async function main() {
  const r = await migrateDb({
    backup: async () => (await backupDb('before-migrate')).name,
    withoutBackup: process.argv.includes('--without-backup'),
    log: (l) => console.log(`db: ${l}`),
  });
  console.log(r.applied.length ? `db: up to date (applied ${r.applied.length})` : 'db: already up to date');
  const made = await ensureBrand();
  if (made) console.log(`db: made the brand "${made}"`);
  process.exit(0);
}

main().catch((e) => {
  console.error(`db: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
