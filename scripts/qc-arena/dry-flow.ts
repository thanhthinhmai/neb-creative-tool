// Free look at what Flow's page sends for each model / aspect / length / frames: the old click-through job
// runs, and its generate call (ogiZ0b image, eb1hJf / nprQif video) is caught and aborted before it leaves
// Chrome — no credits spent (uploads go through: they are free). Writes docs/flow-api/dry-<account>.json.
//   npx tsx --env-file=.env.local scripts/qc-arena/dry-flow.ts <account> <combos.json>
// combos.json: [{ "kind": "video", "model": "Veo 3.1 - Lite", "aspect": "16:9", "len": 8, "start": "<file>", "end": "<file>" },
//               { "kind": "image", "model": "Nano Banana 2.1", "aspect": "1:1", "refs": ["<file>"] }]
// These drive Flow's page (its own requests are what they record), not the API path.
process.env.FLOW_MODE = 'ui';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Route } from 'playwright-core';
import { attach, type BrowserAccount } from '../../lib/browser/chrome';
import { flowImage, flowVideo } from '../../lib/browser/flow';

type Combo = { kind: 'image' | 'video'; model: string; aspect: string; len?: number; start?: string; end?: string; refs?: string[]; prompt?: string };
const [account, combosFile] = process.argv.slice(2) as [BrowserAccount, string];
const combos = JSON.parse(readFileSync(combosFile, 'utf8')) as Combo[];
const GEN = new Set(['ogiZ0b', 'Z9cAtf', 'eb1hJf', 'nprQif']); // Z9cAtf: Nano Banana 3 (2026-12)

/** f.req's inner args, with the reCAPTCHA token and base64 cut. */
function decode(post: string): { rpc: string; args: unknown }[] {
  const freq = new URLSearchParams(post).get('f.req');
  if (!freq) return [];
  const outer = JSON.parse(freq) as [string, string][][];
  const trim = (v: unknown): unknown =>
    typeof v === 'string' ? (v.length > 120 ? `${v.slice(0, 12)}…(${v.length})` : v) : Array.isArray(v) ? v.map(trim) : v;
  return outer[0].map(([rpc, inner]) => ({ rpc, args: trim(JSON.parse(inner)) }));
}

(async () => {
  const { browser, context } = await attach(account);
  let pending: { resolve: (x: unknown) => void } | null = null;
  await context.route('**/data/batchexecute**', async (route: Route) => {
    const url = new URL(route.request().url());
    const rpc = url.searchParams.get('rpcids') ?? '';
    if (GEN.has(rpc)) {
      const calls = decode(route.request().postData() ?? '');
      await route.abort('failed');
      pending?.resolve(calls);
      return;
    }
    await route.continue();
  });

  const out: unknown[] = [];
  for (const c of combos) {
    const ctl = new AbortController();
    const caught = new Promise<unknown>((resolve) => (pending = { resolve }));
    const prompt = c.prompt ?? 'A slow push in on the subject.';
    const job =
      c.kind === 'video'
        ? flowVideo({ prompt, aspectRatio: c.aspect, lengthS: c.len ?? 8, startFile: c.start!, endFile: c.end ?? null, model: c.model, account }, ctl.signal)
        : flowImage({ prompt, aspectRatio: c.aspect, referenceFiles: c.refs ?? [], model: c.model, account }, ctl.signal);
    const result = await Promise.race([caught.then((calls) => ({ calls })), job.then(() => ({ error: 'job finished — NOT caught (credits spent)' }), (e: Error) => ({ error: e.message.slice(0, 300) }))]);
    ctl.abort();
    await job.catch(() => {});
    const label = { kind: c.kind, model: c.model, aspect: c.aspect, len: c.len, end: Boolean(c.end), refs: c.refs?.length ?? 0 };
    console.log(JSON.stringify(label), JSON.stringify(result).slice(0, 600));
    out.push({ ...label, ...result });
  }
  const file = path.join(process.cwd(), 'docs', 'flow-api', `dry-${account}-${Date.now()}.json`);
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log('LOG', file);
  await context.unroute('**/data/batchexecute**').catch(() => {});
  await browser.close().catch(() => {});
  process.exit(0);
})();
