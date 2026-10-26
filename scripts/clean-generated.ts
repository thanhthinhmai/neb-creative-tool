/**
 * Old files in public/generated that nothing uses any more — images, clips,
 * exports, voice and reference videos left by deleted or replaced work (video
 * deletes now move their own files to the trash; this catches the rest).
 *
 *   npm run clean:generated              list what would go (nothing is touched)
 *   npm run clean:generated -- --apply   move them to .trash/generated-<date>/
 *   --min-age-hours=N                    how old a file must be (default 24)
 *
 * A file goes only when ALL hold:
 *   - it is media: png, jpg, webp, mp4, webm, mov, mp3, wav, m4a;
 *   - no row of any table mentions it (every column, JSON included: frames,
 *     histories, templates, exports, analysis…);
 *   - it is older than --min-age-hours (24 by default: nothing being made right now);
 *   - it is not a cache entry (one with a .json sidecar of the same name,
 *     which the app finds by name, not through the database).
 * Moved, not deleted: put a file back by moving it into public/generated.
 */
import { mkdir, readdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { db } from '../lib/db';

const DIR = path.join(process.cwd(), 'public', 'generated');
const hours = Number(process.argv.find((a) => a.startsWith('--min-age-hours='))?.split('=')[1]);
const MIN_AGE_MS = (Number.isFinite(hours) && hours >= 0 ? hours : 24) * 60 * 60 * 1000;
const APPLY = process.argv.includes('--apply');
const MEDIA = /\.(png|jpe?g|webp|mp4|webm|mov|mp3|wav|m4a)$/i;

async function referenced(): Promise<Set<string>> {
  const names = new Set<string>();
  const tables = (await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)) as unknown as {
    rows?: { table_name: string }[];
  } & { table_name: string }[];
  for (const { table_name } of tables.rows ?? tables) {
    const res = (await db.execute(sql.raw(`select row_to_json(t)::text as j from "${table_name}" t`))) as unknown as { rows?: { j: string }[] } & { j: string }[];
    for (const { j } of res.rows ?? res) {
      for (const m of j.matchAll(/generated\/([A-Za-z0-9_-]+\.[A-Za-z0-9]+)/g)) names.add(m[1]);
    }
  }
  return names;
}

async function main() {
  const used = await referenced();
  const files = await readdir(DIR);
  const all = new Set(files);
  const now = Date.now();
  const going: { name: string; bytes: number }[] = [];
  const kept = { used: 0, young: 0, cache: 0 };
  for (const name of files) {
    if (!MEDIA.test(name)) continue;
    if (used.has(name)) {
      kept.used++;
      continue;
    }
    if (all.has(name.replace(/\.[a-z0-9]+$/i, '.json'))) {
      kept.cache++;
      continue;
    }
    const st = await stat(path.join(DIR, name));
    if (now - st.mtimeMs < MIN_AGE_MS) {
      kept.young++;
      continue;
    }
    going.push({ name, bytes: st.size });
  }
  const mb = (b: number) => (b / 1024 / 1024).toFixed(1);
  const total = going.reduce((n, f) => n + f.bytes, 0);
  console.log(`Media files in public/generated: ${files.filter((f) => MEDIA.test(f)).length}`);
  console.log(`  kept — used by the database: ${kept.used}, cache entries: ${kept.cache}, too recent: ${kept.young}`);
  console.log(`  unused and old: ${going.length} (${mb(total)} MB)`);
  if (!APPLY) {
    for (const f of going.slice(0, 15)) console.log(`    ${f.name}  ${mb(f.bytes)} MB`);
    if (going.length > 15) console.log(`    … and ${going.length - 15} more`);
    console.log('\nNothing moved. Run with --apply to move them to the trash folder.');
    return;
  }
  const trash = path.join(process.cwd(), '.trash', `generated-${new Date().toISOString().slice(0, 10)}`);
  await mkdir(trash, { recursive: true });
  for (const f of going) await rename(path.join(DIR, f.name), path.join(trash, f.name));
  console.log(`\nMoved ${going.length} files (${mb(total)} MB) to ${trash}. Delete that folder when you are sure.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
