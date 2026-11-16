import { pool } from '../../lib/db';
import { qcAgentKit } from '../../lib/social/qcAgent';
(async () => {
  const kit = qcAgentKit(process.argv[2]);
  const ctx = { brandId: '', brandName: '', conversationId: 'x', onActivity: () => {} };
  const st = await kit.tools.status.run({}, ctx);
  console.log(String(st).slice(0, 2500));
  const look = await kit.tools.look_shots.run({ shots: [3], which: ['frames', 'clip', 'dense'] }, ctx);
  if (typeof look !== 'string') console.log(look.text, look.images?.map((i) => i.data.length));
  const cr = await kit.tools.crop.run({ shot: 3, items: [{ source: 'frame', box: { x0: 0.2, y0: 0.2, x1: 0.6, y1: 0.5 } }, { source: 'clip', at_s: 0.5, box: { x0: 0.2, y0: 0.2, x1: 0.6, y1: 0.5 } }, { source: 'photo', photo: 1, box: { x0: 0, y0: 0, x1: 1, y1: 1 } }] }, ctx);
  if (typeof cr !== 'string') console.log(cr.text, cr.images?.map((i) => i.data.length));
  const tk = await kit.tools.takes.run({ shot: 3 }, ctx);
  console.log(String(tk).slice(0, 800));
  await pool.end();
})().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
