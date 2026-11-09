/**
 * The measured clip checks (lib/social/clipMeasure.ts) on every clip a Social
 * run's shots have had — the current one and the earlier ones in
 * segments.video_history — next to the reference. Used to calibrate the
 * limits: takes the user accepted must come out clean, takes they rejected
 * must not.
 *
 *   npx tsx --env-file=.env.local scripts/check-clip-measure.ts <runId> [--shot=4] [extra.mp4@4 ...]
 *
 * An extra file is measured as a take of the shot after "@" (1-based).
 */
import { asc, eq } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { segments } from '../lib/db/schema';
import { measureClip, measureIssues } from '../lib/social/clipMeasure';
import { qcReferenceFor } from '../lib/social/clipQc';
import { localPath } from '../lib/storage';

async function main() {
  const args = process.argv.slice(2);
  const runId = args.find((a) => !a.startsWith('--') && !a.includes('@'));
  if (!runId) throw new Error('usage: check-clip-measure.ts <runId> [--shot=N] [file@N ...]');
  const only = args.find((a) => a.startsWith('--shot='))?.slice(7);
  const extras = args.filter((a) => a.includes('@')).map((a) => ({ file: a.slice(0, a.lastIndexOf('@')), shot: Number(a.slice(a.lastIndexOf('@') + 1)) }));
  const segs = await db.select().from(segments).where(eq(segments.runId, runId)).orderBy(asc(segments.index));
  const refUrl = await qcReferenceFor(runId);
  const ref = refUrl ? localPath(refUrl) : null;
  if (!ref) console.log('(no reference video: only jumps are measured)');
  for (const s of segs) {
    const shot = s.index + 1;
    if (only && String(shot) !== only) continue;
    const seconds = s.endS - s.startS;
    const takes: { label: string; file: string | null }[] = [
      { label: 'current', file: s.videoUrl ? localPath(s.videoUrl) : null },
      ...(s.videoHistory ?? []).map((h, i) => ({ label: `history ${i} (${h.replacedBy}, qc ${h.qc?.verdict ?? '-'})`, file: localPath(h.videoUrl) })),
      ...extras.filter((e) => e.shot === shot).map((e) => ({ label: `extra ${e.file.split(/[\\/]/).pop()}`, file: e.file })),
    ];
    console.log(`\nSHOT ${shot}  ${seconds.toFixed(2)}s  ref ${s.startS}–${s.endS}`);
    for (const t of takes) {
      if (!t.file) continue;
      const m = await measureClip(t.file, seconds, ref ? { file: ref, startS: s.startS } : null, { person: s.shotType === 'character' });
      if (!m) {
        console.log(`  ${t.label}: unreadable`);
        continue;
      }
      const issues = measureIssues(m);
      const nums = `amount ${m.amount ?? '-'} timing ${m.timingS ?? '-'}s tail ${m.tailOurs ?? '-'}/${m.tailRef ?? '-'} edges ${m.edgesOurs}/${m.edgesRef ?? '-'} drift ${m.drift ?? "-"} jumps ${m.jumps.map((j) => `${j.atS}s×${j.ratio}`).join(',') || '-'}${m.stillReference ? ' (still ref)' : ''}`;
      const verdict = issues.some((i) => i.severity === 'severe') ? 'FAIL' : issues.length ? 'warn' : 'ok';
      console.log(`  ${verdict.padEnd(4)} ${t.label} — ${t.file.split(/[\\/]/).pop()}\n       ${nums}${issues.length ? `\n       ${issues.map((i) => `[${i.severity}] ${i.note}`).join('\n       ')}` : ''}`);
    }
  }
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  await pool.end();
  process.exit(1);
});
