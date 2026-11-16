import { and, eq } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { segments } from '../../lib/db/schema';
import { replicaImageProviderFor } from '../../lib/providers';
import { imageDifference } from '../../lib/social/sameImage';
(async () => {
  const choice = process.argv[2] || 'openai';
  const [seg] = await db.select().from(segments).where(and(eq(segments.runId, '42373c13-888a-4a63-acc6-1205255b7fa7'), eq(segments.index, 0)));
  const image = replicaImageProviderFor(choice);
  console.log('provider', image.name, 'prompt starts:', seg.framePrompt.slice(0, 80));
  const t0 = Date.now();
  const out = await image.generate({ prompt: seg.framePrompt, aspectRatio: '9:16', referenceUrls: [seg.sceneUrl!, ...(seg.refUrls ?? []).slice(0, 2)] });
  console.log('got', out.imageUrl, ((Date.now() - t0) / 1000).toFixed(0) + 's');
  const { persistRemote } = await import('../../lib/storage');
  const local = await persistRemote(out.imageUrl, 'jpg');
  console.log('diff vs reference', await imageDifference(seg.sceneUrl!, local), local);
  await pool.end(); process.exit(0);
})().catch(async (e) => { console.error('FAIL', e instanceof Error ? e.message : e); await pool.end(); process.exit(1); });
