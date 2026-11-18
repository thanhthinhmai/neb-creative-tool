// Paint Flow's corner mark out of shots' vendor clips saved before lib/render/veoWatermark.ts knew it
// (lib/queue/editorOps.ts cleanFlowMark: re-cut with each shot's own edit, the clip's check kept):
//   npx tsx --env-file=.env.local scripts/qc-arena/clean-omni-mark.ts <runId> [model] [index...]
//   model: the Flow model the clips were made with (default: the run's); index: every shot when left out.
import { and, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../../lib/db';
import { runs, segments } from '../../lib/db/schema';
import { cleanFlowMark } from '../../lib/queue/editorOps';
(async () => {
  const [runId, modelArg, ...idx] = process.argv.slice(2);
  const [run] = await db.select({ videoProvider: runs.videoProvider }).from(runs).where(eq(runs.id, runId));
  const model = modelArg || (run?.videoProvider ?? '').replace(/^flow:/, '').replace(/@.*$/, '');
  if (!model) throw new Error('name the Flow model: the run has none');
  const where = idx.length ? and(eq(segments.runId, runId), inArray(segments.index, idx.map(Number))) : eq(segments.runId, runId);
  for (const seg of await db.select({ id: segments.id, index: segments.index }).from(segments).where(where)) {
    const r = await cleanFlowMark(seg.id, model);
    console.log(`shot ${seg.index + 1}: ${r ? `raw ${r.rawVideoUrl}, clip ${r.videoUrl} (check kept)` : 'no vendor clip'}`);
  }
  await pool.end();
  process.exit(0);
})().catch(async (e) => { console.error('FAIL', e instanceof Error ? e.stack : e); await pool.end().catch(() => {}); process.exit(1); });
