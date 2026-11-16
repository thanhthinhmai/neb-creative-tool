import { inArray, asc } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { segments } from '../../lib/db/schema';
import { imageDifference } from '../../lib/social/sameImage';
(async () => {
  const ids = ['42373c13-888a-4a63-acc6-1205255b7fa7', 'a84cb0eb-ae0c-40f4-ba8e-e1c351819d36', '6b6ffa8b-3a9d-4f05-9532-297f033b0a35', 'b20ed206-59d8-437f-93c8-62a8328aa60f'];
  const segs = await db.select().from(segments).where(inArray(segments.runId, ids)).orderBy(asc(segments.index));
  for (const s of segs) {
    if (!s.sceneUrl) continue;
    const takes = [{ f: s.frameUrl, qc: s.frameQc }, ...(s.frameHistory ?? []).map((h) => ({ f: h.frameUrl, qc: h.frameQc }))];
    for (const t of takes) {
      if (!t.f) continue;
      const d = await imageDifference(s.sceneUrl, t.f);
      const note = (t.qc?.issues ?? []).map((i) => i.note).join(' ').slice(0, 90);
      console.log(s.runId.slice(0, 4), 'shot', s.index + 1, d?.toFixed(2), t.f, /vest|red|Georgia|unchanged|reference/i.test(note) ? '<< ' + note : '');
    }
  }
  await pool.end();
})();
