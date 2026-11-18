// One Flow job by the API path (lib/browser/flowApi.ts) on ONE account, saved to /generated, nothing saved to a run:
//   npx tsx --env-file=.env.local scripts/qc-arena/try-flow-api.ts <account> image ["prompt"] [ref1,ref2] [model] [aspect]
//   npx tsx --env-file=.env.local scripts/qc-arena/try-flow-api.ts <account> video <start> [end|-] [model] [lengthS] [aspect] ["prompt"]
import type { BrowserAccount } from '../../lib/browser/chrome';
import { flowImage, flowVideo } from '../../lib/browser/flow';
import { save } from '../../lib/storage';
import { pool } from '../../lib/db';
(async () => {
  const [account, kind, a, b, c, d, e, f] = process.argv.slice(2) as [BrowserAccount, string, ...string[]];
  const t0 = Date.now();
  const out =
    kind === 'video'
      ? await flowVideo({ prompt: f || 'The camera slowly pushes in while the subject turns and smiles.', aspectRatio: e || '9:16', lengthS: Number(d || 8), startFile: a, endFile: b && b !== '-' ? b : null, model: c || 'Veo 3.1 - Lite', account })
      : await flowImage({ prompt: a || 'A white ceramic coffee mug on a wooden table by a window, soft morning light, photo', aspectRatio: d || '9:16', referenceFiles: b ? b.split(',') : [], model: c || 'Nano Banana Pro', account });
  const saved = await save({ data: out.data, ext: out.ext, key: `flow-api-test|${Date.now()}` });
  console.log(`[${account}] OK ${saved.url} ${out.ext} ${out.data.length} bytes${out.durationS ? ` ${out.durationS}s` : ''} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  // pool.end() waits for every connection: it hung while chrome.ts kept the Flow slot connection.
  const guard = setTimeout(() => (console.error('pool.end() hung'), process.exit(2)), 20_000);
  await pool.end();
  clearTimeout(guard);
  console.log('pool closed');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e instanceof Error ? e.message : e); process.exit(1); });
