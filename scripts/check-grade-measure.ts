/**
 * Calibration for the measured grade check (lib/social/gradeMeasure.ts — the app checks a clip
 * against its own start frame; the reference rows show why not against the reference): every
 * Social shot's drawn start frame against its reference frame, and its clips
 * (kept, and replaced ones in video_history) against the reference stretch.
 * Kept takes should come out clean; prints the spread and how many each limit flags.
 *   npx tsx --env-file=.env.local scripts/check-grade-measure.ts [runId…] [--max=200]
 */
import { desc, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments } from '../lib/db/schema';
import { compareGrades, gradeNotes, gradeOfImage, gradeOfStretch, GRADE_LIMITS, type GradeCompare } from '../lib/social/gradeMeasure';
import { qcReferenceFor } from '../lib/social/clipQc';
import { localPath } from '../lib/storage';

async function main() {
  const args = process.argv.slice(2);
  const max = Number(args.find((a) => a.startsWith('--max='))?.slice(6) ?? 200);
  const ids = args.filter((a) => !a.startsWith('--'));
  const runRows = ids.length ? ids : (await db.select({ id: runs.id }).from(runs).where(eq(runs.voiceId, 'social')).orderBy(desc(runs.createdAt)).limit(80)).map((r) => r.id);
  const segs = (await db.select().from(segments).where(inArray(segments.runId, runRows))).slice(0, max);
  const rows: { kind: 'frame' | 'kept clip' | 'replaced clip' | 'kept vs own frame' | 'replaced vs own frame'; c: GradeCompare }[] = [];
  // Test runs hold flat colour cards: a picture with no spread is not a grade.
  const real = (g: { black: number; white: number } | null) => Boolean(g && g.white - g.black > 40);
  const refs = new Map<string, string | null>();
  for (const s of segs) {
    if (!refs.has(s.runId)) refs.set(s.runId, await qcReferenceFor(s.runId).then((u) => (u ? localPath(u) : null)).catch(() => null));
    const ref = refs.get(s.runId);
    const scene = s.sceneUrl ? localPath(s.sceneUrl) : null;
    const frame = s.frameUrl ? localPath(s.frameUrl) : null;
    if (scene && frame) {
      const [a, b] = await Promise.all([gradeOfImage(scene).catch(() => null), gradeOfImage(frame).catch(() => null)]);
      if (real(a) && real(b)) rows.push({ kind: 'frame', c: compareGrades(b!, a!) });
    }
    if (!ref) continue;
    const seconds = s.endS - s.startS;
    const refStart = (s as { refStartS?: number | null }).refStartS ?? s.startS;
    const refGrade = await gradeOfStretch(ref, refStart, seconds);
    if (!real(refGrade)) continue;
    const own = frame ? await gradeOfImage(frame).catch(() => null) : null;
    const takes = [
      { kind: 'kept clip' as const, url: s.videoUrl },
      ...((s.videoHistory ?? []) as { videoUrl: string }[]).map((h) => ({ kind: 'replaced clip' as const, url: h.videoUrl })),
    ];
    for (const t of takes) {
      const f = t.url ? localPath(t.url) : null;
      if (!f) continue;
      const g = await gradeOfStretch(f, 0, seconds);
      if (!real(g)) continue;
      rows.push({ kind: t.kind, c: compareGrades(g!, refGrade!) });
      if (real(own) && t.kind === 'kept clip') rows.push({ kind: 'kept vs own frame', c: compareGrades(g!, own!) });
      if (real(own) && t.kind === 'replaced clip') rows.push({ kind: 'replaced vs own frame', c: compareGrades(g!, own!) });
    }
  }
  const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  for (const kind of ['frame', 'kept clip', 'replaced clip', 'kept vs own frame', 'replaced vs own frame'] as const) {
    const r = rows.filter((x) => x.kind === kind);
    if (!r.length) continue;
    const show = (name: keyof GradeCompare) => {
      const v = r.map((x) => x.c[name]).filter((x): x is number => x != null);
      return `${name} p2 ${q(v, 0.02)} p50 ${q(v, 0.5)} p98 ${q(v, 0.98)}`;
    };
    console.log(`${kind}: ${r.length} · flagged ${r.filter((x) => gradeNotes(x.c).length).length}`);
    console.log(`   ${show('dLuma')} · ${show('dBlack')} · ${show('dWhite')}`);
    console.log(`   ${show('satRatio')} · ${show('dWarmth')}`);
    const by: Record<string, number> = {};
    for (const x of r) for (const n of gradeNotes(x.c)) { const k = n.replace(/\(.*?\)|[\d.]+×?/g, '').slice(0, 50); by[k] = (by[k] ?? 0) + 1; }
    for (const [k, v] of Object.entries(by)) console.log(`   ${v} × ${k}`);
  }
  console.log(`limits: ${JSON.stringify(GRADE_LIMITS)}`);
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
