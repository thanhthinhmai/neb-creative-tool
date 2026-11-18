// Step 1 of a Social clone without the run: project from a reference link + product photo, analysed — so the plan
// can be read and fixed (PATCH /api/social/:id) before the run. Step 2: clone-run.ts <projectId> <image> <video>.
//   npx tsx --env-file=.env.local scripts/qc-arena/clone-analyze.ts <videoLink> <photoUrl> "<productName>" "<facts>"
import { eq } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { socialProjects, socialTemplates } from '../../lib/db/schema';
import { analyzeProject } from '../../lib/social/project';
import { persistRemote } from '../../lib/storage';
import { validateVideoLink } from '../../lib/social/download';

(async () => {
  const [link, photo, productName, facts] = process.argv.slice(2);
  const [t] = await db.select({ brandId: socialTemplates.brandId }).from(socialTemplates).limit(1);
  const url = await persistRemote(photo, 'jpg');
  const [p] = await db.insert(socialProjects).values({
    brandId: t.brandId, name: `${productName} clone`, productName, brief: 'stitched', aspectRatio: '9:16', styleId: 'hyper-realism',
    adKind: 'social', productFacts: facts, textMode: 'onscreen', referenceVideoUrl: '', sourceUrl: validateVideoLink(link),
    durationS: 0, photos: [{ url }], status: 'downloading',
  }).returning();
  console.log('project', p.id, 'photo', url);
  await analyzeProject(p.id);
  const [row] = await db.select().from(socialProjects).where(eq(socialProjects.id, p.id));
  console.log('status', row.status, row.error ?? '', 'duration', row.durationS);
  await pool.end();
  process.exit(row.status === 'ready' ? 0 : 1);
})().catch(async (e) => { console.error('FAIL', e instanceof Error ? e.stack : e); await pool.end(); process.exit(1); });
