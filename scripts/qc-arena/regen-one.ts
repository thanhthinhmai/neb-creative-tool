/** One new take for a shot: npx tsx --env-file=.env.local scripts/qc-arena/regen-one.ts <segmentId> [--clear-flow] */
import { clearAll } from '../../lib/accounts/health';
import { enqueueRegenerate } from '../../lib/queue/editorOps';
(async () => {
  if (process.argv.includes('--clear-flow')) clearAll('browser:flow');
  const r = await enqueueRegenerate({ segmentId: process.argv[2], mode: 'video_only', note: 'QC test arm 3: new take after Flow came back' });
  console.log(JSON.stringify(r));
  setTimeout(() => process.exit(0), 1500);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
