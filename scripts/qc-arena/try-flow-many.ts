// N Flow clips at once on ONE account by the API path, to check the slots (FLOW_SLOTS) — saved to /generated only:
//   npx tsx --env-file=.env.local scripts/qc-arena/try-flow-many.ts <account> <n> <startImage> ["Veo 3.1 - Lite"]
import type { BrowserAccount } from '../../lib/browser/chrome';
import { flowVideo } from '../../lib/browser/flow';
import { save } from '../../lib/storage';

const PROMPTS = [
  'The camera slowly pushes in; steam rises from the mug.',
  'A gentle breeze moves the curtain; the light flickers softly across the table.',
  'The camera drifts slowly to the left; dust sparkles in the sunbeam.',
  'A hand reaches in and lifts the mug out of frame.',
  'The camera slowly pulls back to reveal more of the room.',
];

(async () => {
  const [account, n, start, model = 'Veo 3.1 - Lite'] = process.argv.slice(2) as [BrowserAccount, string, string, string?];
  const t0 = Date.now();
  const results = await Promise.allSettled(
    PROMPTS.slice(0, Number(n)).map(async (prompt, i) => {
      const t = Date.now();
      const out = await flowVideo({ prompt, aspectRatio: '9:16', lengthS: 8, startFile: start, model, account });
      const saved = await save({ data: out.data, ext: out.ext, key: `flow-many|${Date.now()}|${i}` });
      return `#${i + 1} ${saved.url} ${out.ext} ${out.data.length} bytes, started +${((t - t0) / 1000).toFixed(0)}s, done +${((Date.now() - t0) / 1000).toFixed(0)}s`;
    }),
  );
  for (const r of results) console.log(r.status === 'fulfilled' ? `OK ${r.value}` : `FAIL ${(r.reason as Error).message}`);
  process.exit(0);
})();
