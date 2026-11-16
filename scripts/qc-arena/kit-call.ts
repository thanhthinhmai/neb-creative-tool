/** Call one QC-agent tool by hand: npx tsx --env-file=.env.local scripts/qc-arena/kit-call.ts <runId> <tool> '<json input>' */
import { qcAgentKit } from '../../lib/social/qcAgent';
(async () => {
  const kit = qcAgentKit(process.argv[2]);
  const out = await kit.tools[process.argv[3]].run(JSON.parse(process.argv[4] ?? "{}"), {} as never);
  console.log(typeof out === 'string' ? out : (out as { text?: string }).text ?? JSON.stringify(out).slice(0, 3000));
  setTimeout(() => process.exit(0), 1500);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
