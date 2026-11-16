/**
 * Dry run of the auto-fix motion rewrite on one shot: prints the new text, writes nothing.
 *   npx tsx --env-file=.env.local scripts/qc-arena/try-rewrite.ts <runId> <shot 1-based>
 */
import { and, eq } from 'drizzle-orm';
import { db } from '../../lib/db';
import { segments } from '../../lib/db/schema';
import { clipStrips, qcReferenceFor } from '../../lib/social/clipQc';
import { rewriteMotionText } from '../../lib/social/fixRewrite';

(async () => {
  const [runId, n] = [process.argv[2], Number(process.argv[3] ?? 1)];
  const [seg] = await db.select().from(segments).where(and(eq(segments.runId, runId), eq(segments.index, n - 1)));
  const text = seg.animationSubject || seg.animationPrompt;
  const hist = (seg.videoHistory ?? []).filter((v) => v.qc?.issues?.some((i) => i.severity === 'severe'));
  // Pretend the newest failed take is the current one.
  const cur = hist[0] ?? null;
  const findings = (cur?.qc?.issues ?? seg.qc?.issues ?? []).map((i) => i.note);
  const referenceUrl = await qcReferenceFor(runId);
  const clip = cur?.videoUrl ?? seg.videoUrl!;
  const pictures = await clipStrips({ clipUrl: clip, referenceUrl, startS: seg.startS, seconds: seg.endS - seg.startS });
  const tried = (seg.videoHistory ?? []).filter((v) => v.motion && v !== cur).map((v) => ({ text: v.motion!, outcome: (v.qc?.issues ?? []).filter((i) => i.severity === 'severe').map((i) => i.note).join('; ') || v.qc?.verdict || '?' }));
  console.log('pictures:', pictures.filter((p) => p.type === 'image').length, '| tried:', tried.length, '| findings:', findings);
  console.log('\nCURRENT:', cur?.motion ?? text);
  const r = await rewriteMotionText({ text: cur?.motion ?? text, findings, pictures, tried });
  console.log('\nNEW:', r.text, '\n\nCHANGED:', r.changed);
  process.exit(0);
})();
