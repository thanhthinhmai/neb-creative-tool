/**
 * Calibration for the measured face check (lib/social/faceMeasure.ts): every
 * Social shot with a person, its drawn start frame against its reference frame,
 * and its clips (the kept one and the replaced ones in video_history) against the
 * reference stretch. Kept takes should come out clean; prints the numbers and how
 * many takes each limit would flag.
 *   npx tsx --env-file=.env.local scripts/check-face-measure.ts [runId…] [--max=200]
 */
import { desc, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../lib/db';
import { runs, segments } from '../lib/db/schema';
import { detectFaces } from '../lib/render/faces';
import { compareFaces, faceNotes, faceSamples, FACE_LIMITS, type FaceCompare } from '../lib/social/faceMeasure';
import { qcReferenceFor } from '../lib/social/clipQc';
import { localPath } from '../lib/storage';

async function main() {
  const args = process.argv.slice(2);
  const max = Number(args.find((a) => a.startsWith('--max='))?.slice(6) ?? 200);
  const ids = args.filter((a) => !a.startsWith('--'));
  const runRows = ids.length ? ids : (await db.select({ id: runs.id }).from(runs).where(eq(runs.voiceId, 'social')).orderBy(desc(runs.createdAt)).limit(80)).map((r) => r.id);
  const segs = (await db.select().from(segments).where(inArray(segments.runId, runRows))).filter((s) => s.shotType === 'character').slice(0, max);
  const rows: { kind: 'frame' | 'kept clip' | 'replaced clip'; c: FaceCompare; notes: string[] }[] = [];
  const refs = new Map<string, string | null>();
  for (const s of segs) {
    if (!refs.has(s.runId)) refs.set(s.runId, await qcReferenceFor(s.runId).then((u) => (u ? localPath(u) : null)).catch(() => null));
    const ref = refs.get(s.runId);
    const scene = s.sceneUrl ? localPath(s.sceneUrl) : null;
    const frame = s.frameUrl ? localPath(s.frameUrl) : null;
    if (scene && frame) {
      const [a, b] = await Promise.all([detectFaces(scene), detectFaces(frame)]);
      const pick = (fs: typeof a) => fs.find((f) => f.size >= FACE_LIMITS.minSize) ?? null;
      const c = compareFaces([pick(b)], [pick(a)]);
      rows.push({ kind: 'frame', c, notes: faceNotes(c) });
    }
    if (!ref) continue;
    const seconds = s.endS - s.startS;
    const refStart = (s as { refStartS?: number | null }).refStartS ?? s.startS;
    const refFaces = await faceSamples(ref, refStart, seconds);
    if (refFaces.filter(Boolean).length < FACE_LIMITS.minShare * refFaces.length) continue;
    const takes = [
      { kind: 'kept clip' as const, url: s.videoUrl },
      ...((s.videoHistory ?? []) as { videoUrl: string }[]).map((h) => ({ kind: 'replaced clip' as const, url: h.videoUrl })),
    ];
    for (const t of takes) {
      const f = t.url ? localPath(t.url) : null;
      if (!f) continue;
      const c = compareFaces(await faceSamples(f, 0, seconds), refFaces);
      rows.push({ kind: t.kind, c, notes: faceNotes(c) });
    }
  }
  for (const kind of ['frame', 'kept clip', 'replaced clip'] as const) {
    const r = rows.filter((x) => x.kind === kind && x.c.refShare >= FACE_LIMITS.minShare);
    const ratios = r.map((x) => x.c.sizeRatio).filter((v): v is number => v != null).sort((a, b) => a - b);
    const q = (p: number) => ratios[Math.min(ratios.length - 1, Math.floor(p * ratios.length))];
    const dxs = r.map((x) => Math.abs(x.c.dx ?? 0)).sort((a, b) => a - b);
    console.log(`${kind}: ${r.length} judged · size ratio p5 ${q(0.05)} p50 ${q(0.5)} p95 ${q(0.95)} · |dx| p90 ${dxs[Math.floor(dxs.length * 0.9)]?.toFixed(3)} · no face in ours ${r.filter((x) => x.c.ourShare === 0).length} · flagged ${r.filter((x) => x.notes.length).length}`);
    const at = (lo: number, hi: number) => ratios.filter((v) => v < lo || v > hi).length;
    console.log(`   min ${ratios[0]} max ${ratios[ratios.length - 1]} · flagged at 0.7–1.4: ${at(0.7, 1.4)} · at 0.75–1.35: ${at(0.75, 1.35)} · at 0.8–1.3: ${at(0.8, 1.3)}`);
    for (const x of r.filter((y) => y.notes.length).slice(0, 6)) console.log(`   ${x.notes.join(' | ')}`);
  }
  await pool.end();
}
main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
