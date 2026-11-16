/** The free-fix candidates for a shot (measure only, nothing applied): try-windows.ts <runId> <shot 1-based> */
import { and, eq } from 'drizzle-orm';
import { db } from '../../lib/db';
import { segments } from '../../lib/db/schema';
import { bestWindows } from '../../lib/social/autoWindow';
import { qcReferenceFor } from '../../lib/social/clipQc';
(async () => {
  const [runId, shot] = [process.argv[2], Number(process.argv[3])];
  const [seg] = await db.select().from(segments).where(and(eq(segments.runId, runId), eq(segments.index, shot - 1)));
  const ref = await qcReferenceFor(runId);
  const picks = await bestWindows(seg, ref!, { speedMin: 0.95, speedMax: 1.25 }, 5);
  console.log('current', seg.post, 'issues now:', (seg.qc?.issues ?? []).map((i) => `${i.severity} ${i.kind}`).join(', '));
  for (const p of picks) console.log(p.fromS, '-', p.toS, 'score', p.score, 'current', p.currentScore, p.issues.map((i) => `${i.severity} ${i.kind}`).join(', '));
  process.exit(0);
})();
