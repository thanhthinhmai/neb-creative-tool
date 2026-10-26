/**
 * Render a run to MP4. Run: npm run render -- <runId>
 * With no id, renders the most recent finished run.
 */
import { desc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs } from '../lib/db/schema';
import { renderRun } from '../lib/render/render';
import { localPath } from '../lib/storage';
import { probeDuration } from '../lib/render/ffmpeg';

async function main() {
  let id = process.argv[2];
  if (!id) {
    const [latest] = await db
      .select({ id: runs.id, name: runs.name })
      .from(runs)
      .where(eq(runs.status, 'ready'))
      .orderBy(desc(runs.createdAt))
      .limit(1);
    if (!latest) throw new Error('No finished run to render.');
    id = latest.id;
    console.log(`\nrendering latest finished run: ${latest.name}`);
  }

  const t0 = Date.now();
  const out = await renderRun(id);
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);

  const file = localPath(out.url)!;
  const actual = await probeDuration(file);
  const { statSync } = await import('node:fs');

  console.log(`\n  rendered in ${seconds}s`);
  console.log(`  file       ${out.url}  (${(statSync(file).size / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`  segments   ${out.segments}${out.placeholders ? ` (${out.placeholders} placeholder)` : ''}`);
  console.log(`  audio      ${out.durationS.toFixed(2)}s`);
  console.log(`  video      ${actual.toFixed(2)}s`);
  const drift = Math.abs(actual - out.durationS);
  console.log(
    `  drift      ${drift.toFixed(2)}s  ${drift < 0.35 ? 'IN SYNC' : 'OUT OF SYNC — video does not match the audio master'}\n`,
  );
  process.exitCode = drift < 0.35 ? 0 : 1;
}

main()
  .catch((e) => {
    console.error(`\n${e instanceof Error ? e.message : e}\n`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
