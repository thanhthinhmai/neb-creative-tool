import { asc, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { jobs, segments } from '../../lib/db/schema';
const ARMS: Record<string, string> = { app: 'a84cb0eb-ae0c-40f4-ba8e-e1c351819d36', skill: '6b6ffa8b-3a9d-4f05-9532-297f033b0a35', agent: 'b20ed206-59d8-437f-93c8-62a8328aa60f' };
const BASE = '42373c13-888a-4a63-acc6-1205255b7fa7';
const v = (q: { verdict?: string; issues?: { severity: string; kind: string }[] } | null | undefined) => (q ? `${q.verdict}[${(q.issues ?? []).filter((i) => i.severity === 'severe').map((i) => i.kind).join(',')}]` : '-');
(async () => {
  const base = await db.select().from(segments).where(eq(segments.runId, BASE)).orderBy(asc(segments.index));
  for (const [arm, runId] of Object.entries(ARMS)) {
    console.log(`\n######## ${arm}`);
    const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
    const js = await db.select().from(jobs).where(inArray(jobs.runId, [runId])).orderBy(asc(jobs.createdAt));
    for (const s of segs) {
      if (s.index > 3) continue;
      const b = base[s.index];
      console.log(`\n== shot ${s.index + 1}`);
      if (s.frameSubject !== b.frameSubject) console.log('  PICTURE CHANGED:', s.frameSubject.slice(0, 600));
      if ((s.endFramePrompt ?? '') !== (b.endFramePrompt ?? '')) console.log('  END PICTURE CHANGED:', (s.endFramePrompt ?? '').slice(0, 600));
      if (s.animationSubject !== b.animationSubject) console.log('  MOTION CHANGED:', s.animationSubject.slice(0, 600));
      if (JSON.stringify(s.post) !== JSON.stringify(b.post)) console.log('  POST:', JSON.stringify(b.post), '->', JSON.stringify(s.post));
      for (const j of js.filter((x) => x.segmentId === s.id)) {
        const a = j.payload?.autoFix as { approach?: string; signal?: string } | undefined;
        console.log(`  job ${j.createdAt.toISOString().slice(11, 19)} ${a ? `AUTOFIX ${a.approach} (${a.signal})` : `MANUAL ${String(j.payload?.note ?? '').slice(0, 60)}`} mode=${j.payload?.mode}${j.payload?.frameOnly ? ' frameOnly' : ''}${j.payload?.zoomOut ? ' zoom' : ''}${j.payload?.videoProvider ? ' vp=' + j.payload.videoProvider : ''} -> ${j.status}${j.error ? ' ' + j.error.slice(0, 70) : ''}`);
      }
      const fh = (s.frameHistory ?? []).map((h) => `${(h as { reason?: string }).reason ?? '?'}@${String((h as { at?: string }).at ?? '').slice(11, 19)}:${v(h.frameQc)}`).reverse();
      console.log('  frames (old→new):', [...fh, `CURRENT:${v(s.frameQc)}`].join(' | '));
      const vh = (s.videoHistory ?? []).map((h) => `${(h as { reason?: string }).reason ?? '?'}@${String((h as { at?: string }).at ?? '').slice(11, 19)}:${v(h.qc)}`).reverse();
      console.log('  clips (old→new):', [...vh, `CURRENT:${v(s.qc)}`].join(' | '));
    }
  }
  await pool.end();
})();
