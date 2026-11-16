import { eq, and } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { segments } from '../../lib/db/schema';
import { GrokBrowserVideoProvider } from '../../lib/providers/browser';
(async () => {
  const [seg] = await db.select().from(segments).where(and(eq(segments.runId, 'b20ed206-59d8-437f-93c8-62a8328aa60f'), eq(segments.index, 4)));
  console.log('frame', seg.frameUrl, 'end', seg.endFrameUrl, 'len', seg.genLength);
  console.log('motion', (seg.animationPrompt || seg.animationSubject).slice(0, 300));
  const t0 = Date.now();
  const p = new GrokBrowserVideoProvider();
  const out = await p.generate({ prompt: seg.animationPrompt || seg.animationSubject, startFrameUrl: seg.frameUrl!, endFrameUrl: null, aspectRatio: '9:16', lengthS: 6, cameraFixed: Boolean(seg.cameraFixed) } as never);
  console.log('OK', out, ((Date.now() - t0) / 1000).toFixed(0) + 's');
  await pool.end();
  process.exit(0);
})().catch(async (e) => { console.error('FAIL', e instanceof Error ? e.message : e); await pool.end(); process.exit(1); });
