import path from 'node:path';
import os from 'node:os';
import { measureClip } from '../../../lib/social/clipMeasure';
const g = path.join(os.tmpdir(), 'ct-uitest', 'cap', 'data', 'generated');
(async () => {
  const ref = path.join(g, '306605c90374851db862476c.mp4');
  for (const startS of [8.933, 2.267]) {
    const m = await measureClip(path.join(g, 'd467a1109090a1340069e74b.mp4'), 2.727, { file: ref, startS }, { person: false });
    console.log(startS, JSON.stringify({ edgesRef: m.edgesRef, tailRef: m.tailRef, amount: m.amount, timingS: m.timingS, drift: m.drift, jumps: m.jumps }));
  }
})();
void (async () => {
  const { motionOf } = await import('../../../lib/queue/qcRounds');
  const ref = path.join(g, '306605c90374851db862476c.mp4');
  console.log('motionOf ref shot-2 stretch', await motionOf(ref, 8.933, 2.727), '| clock-time stretch', await motionOf(ref, 2.267, 2.727), '| ours', await motionOf(path.join(g, 'd467a1109090a1340069e74b.mp4'), 0, 2.727));
})();
