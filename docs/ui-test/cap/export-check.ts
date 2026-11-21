// checkExport's reference stretches on a skipped-shot timeline, with synthetic videos (free, no DB):
// reference black 9.3–9.8 (in kept shot 2's stretch 8.933–11.66) and 4.0–4.5 (a skipped shot), red still 0.5–1.4;
// export black 2.634–3.134 (= ref 9.3–9.8) and 4.0–4.5 (= ref 10.67–11.17, not black there), red still 0.5–1.4.
import os from 'node:os';
import path from 'node:path';
process.env.APP_DATA_DIR = path.join(os.tmpdir(), 'ct-uitest', 'cap', 'data');
void (async () => {
  const { checkExport } = await import('../../../lib/social/exportQc');
  const base = { exportUrl: '/generated/uitest-exp-synth.mp4', referenceUrl: '/generated/uitest-ref-synth.mp4' };
  const skipped = [{ startS: 0, endS: 2.267, refStartS: 0 }, { startS: 2.267, endS: 4.994, refStartS: 8.933 }];
  const clock = skipped.map(({ startS, endS }) => ({ startS, endS }));
  for (const [name, shots] of [['per-shot stretches', skipped], ['clock time (old rule)', clock]] as const) {
    const r = await checkExport({ ...base, shots });
    console.log(name, r.verdict, JSON.stringify(r.issues.filter((i) => i.kind === 'black' || i.kind === 'frozen').map((i) => `${i.kind}@${i.atS?.toFixed(2)}`)));
  }
  process.exit(0);
})();
