import { and, eq } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { segments } from '../../lib/db/schema';
import { clearAll } from '../../lib/accounts/health';
import { FlowVideoProvider } from '../../lib/providers/browser';
(async () => {
  clearAll('browser:flow');
  const [seg] = await db.select().from(segments).where(and(eq(segments.runId, '42373c13-888a-4a63-acc6-1205255b7fa7'), eq(segments.index, 2)));
  const t0 = Date.now();
  try {
    const out = await new FlowVideoProvider('Veo 3.1 - Fast').generate({ prompt: seg.animationPrompt || seg.animationSubject, startFrameUrl: seg.frameUrl!, endFrameUrl: null, aspectRatio: '9:16', lengthS: 8, cameraFixed: false } as never);
    console.log('OK', out.videoUrl, ((Date.now() - t0) / 1000).toFixed(0) + 's');
  } catch (e) {
    console.log('FAIL', e instanceof Error ? e.message.slice(0, 400) : e);
  }
  await pool.end();
  setTimeout(() => process.exit(0), 1000);
})();
