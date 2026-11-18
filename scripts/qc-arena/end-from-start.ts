// A shot's end frame drawn FROM its own start frame (same set, same light, same hanger), only the
// product turned to another side — for a turn whose separately drawn end frame had another set
// (the clip then jumps mid-shot to it). Saves it as the shot's end frame; the clip is not remade.
//   npx tsx --env-file=.env.local scripts/qc-arena/end-from-start.ts <segmentId> "<what the end shows>" <photoUrl>...
import { eq } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { runs, segments } from '../../lib/db/schema';
import { replicaImageProviderFor } from '../../lib/providers';
import { persistRemote } from '../../lib/storage';
import { removeLetterbox } from '../../lib/render/letterbox';
(async () => {
  const [segmentId, endView, ...photos] = process.argv.slice(2);
  const [seg] = await db.select().from(segments).where(eq(segments.id, segmentId));
  const [run] = await db.select().from(runs).where(eq(runs.id, seg.runId));
  if (!seg.frameUrl) throw new Error('no start frame');
  const prompt =
    'Image 1 is a real photograph. Keep image 1 exactly: the same camera position, lens, framing and crop; the same background in every detail ' +
    '(the wall, the shelf and everything on it, the lamps and their glow, the rail, the blur); the same light; the same hanger at the same place; ' +
    'the same hand and arm holding the hanger hook in the same place; the garment at exactly the same size and position, with the same length and drape. ' +
    'Only one change: the garment has been turned half a turn on its hanger and now shows its BACK toward the camera. ' +
    `The back, as images 2 and 3 show it: ${endView} ` +
    'Its body fabric is exactly the same bright, cool white as the front in image 1 (never cream or ivory). ' +
    'Nothing else changes. A real photograph of a real full-size product. No on-screen text, captions or watermarks.';
  const out = await replicaImageProviderFor(run.imageProvider).generate({ prompt, aspectRatio: run.aspectRatio, referenceUrls: [seg.frameUrl, ...photos] } as never);
  const url = await removeLetterbox(await persistRemote(out.imageUrl, 'jpg'));
  // Same shape as editorOps withHistory (newest first), so Restore on the run page offers the old pair.
  const history = [{ frameUrl: seg.frameUrl, endFrameUrl: seg.endFrameUrl, frameQc: seg.frameQc ?? null, at: new Date().toISOString(), replacedBy: 'end frame drawn from the start frame' }, ...(seg.frameHistory ?? [])].slice(0, 20);
  await db.update(segments).set({ endFrameUrl: url, frameHistory: history as never, updatedAt: new Date() }).where(eq(segments.id, seg.id));
  console.log('end frame', url, '(was', seg.endFrameUrl + ')');
  await pool.end(); process.exit(0);
})().catch(async (e) => { console.error('FAIL', e instanceof Error ? e.message : e); await pool.end().catch(() => {}); process.exit(1); });
