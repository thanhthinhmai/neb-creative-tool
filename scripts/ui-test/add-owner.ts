// Test copies made from the REAL database (launch.mjs --from-real) hold the user's own
// accounts, whose passwords the test agents must not know. This adds the test owner
// uitest / uitest-pass-123 to such a COPY (never the real database).
//
//   npx tsx scripts/ui-test/add-owner.ts <area>
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const area = process.argv[2];
if (!area || !/^[a-z0-9-]+$/.test(area) || area === 'real') {
  console.error('usage: npx tsx scripts/ui-test/add-owner.ts <area> (a test copy, never "real")');
  process.exit(1);
}
const db = path.join(os.tmpdir(), 'ct-uitest', area, 'data', 'db');
const log = readFileSync(path.join(os.tmpdir(), 'ct-uitest', area, 'data', 'logs', 'desktop.log'), 'utf8');
const port = [...log.matchAll(/database on 127\.0\.0\.1:(\d+)/g)].pop()?.[1];
if (!port) throw new Error('the copy has not started its database yet');
const pw = readFileSync(path.join(db, 'password'), 'utf8').trim();
process.env.DATABASE_URL = `postgres://creative:${encodeURIComponent(pw)}@127.0.0.1:${port}/creative`;

// tsx compiles this file as CommonJS (no top-level await).
void (async () => {
  const { eq } = await import('drizzle-orm');
  const { db: conn } = await import('../../lib/db');
  const { appUsers } = await import('../../lib/db/schema');
  const { hashPassword } = await import('../../lib/auth/password');
  const [had] = await conn.select({ id: appUsers.id }).from(appUsers).where(eq(appUsers.username, 'uitest'));
  if (had) await conn.update(appUsers).set({ passwordHash: await hashPassword('uitest-pass-123'), role: 'owner', disabled: false }).where(eq(appUsers.id, had.id));
  else await conn.insert(appUsers).values({ username: 'uitest', passwordHash: await hashPassword('uitest-pass-123'), role: 'owner' });
  console.log(`uitest owner ready in the ${area} copy`);
  process.exit(0);
})();
