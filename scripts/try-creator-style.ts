/**
 * Compare 3–5 analysed Social projects (lib/social/creatorStyle.ts): steady vs varies.
 *   npx tsx --env-file=.env.local scripts/try-creator-style.ts <idprefix…>   (no ids: the latest real references)
 */
import { desc, sql } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { socialProjects } from '../lib/db/schema';
import { compareTraits, traitsOf, type VideoTraits } from '../lib/social/creatorStyle';

async function main() {
  const pre = process.argv.slice(2);
  const rows = pre.length
    ? (await Promise.all(pre.map((p) => db.select().from(socialProjects).where(sql`${socialProjects.id}::text like ${p + '%'}`).limit(1)))).flat()
    : await db.select().from(socialProjects).orderBy(desc(socialProjects.createdAt)).limit(60);
  const seen = new Set<string>();
  const vs: VideoTraits[] = [];
  for (const r of rows) {
    if (seen.has(r.referenceVideoUrl)) continue;
    const t = traitsOf(r);
    if (!t || t.shots < 2) continue;
    seen.add(r.referenceVideoUrl);
    vs.push(t);
    if (vs.length >= 5) break;
  }
  for (const v of vs) console.log(JSON.stringify(v));
  const s = compareTraits(vs);
  for (const t of s.traits) console.log(`${t.verdict.padEnd(7)} ${t.summary}`);
  console.log(`\n${s.notes}`);
  await pool.end();
}
main().catch(async (e) => { console.error(e); await pool.end().catch(() => {}); process.exit(1); });
