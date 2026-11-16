import { eq } from 'drizzle-orm';
import { copyFile } from 'node:fs/promises';
import { db, pool } from '../../lib/db';
import { jobs, projects } from '../../lib/db/schema';
import { enqueueExport } from '../../lib/queue/editorOps';
import { localPath } from '../../lib/storage';
(async () => {
  const [runId, to] = process.argv.slice(2);
  const { jobId } = await enqueueExport(runId);
  for (;;) {
    const [j] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    if (j.status === 'done') break;
    if (j.status === 'failed' || j.status === 'cancelled') throw new Error(j.error ?? 'failed');
    await new Promise((r) => setTimeout(r, 5000));
  }
  const [p] = await db.select().from(projects).where(eq(projects.runId, runId));
  await copyFile(localPath(p.exportUrl!)!, to);
  console.log('ok', p.exportUrl);
  await pool.end();
})().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
