/**
 * One image from ChatGPT directly (the account signed in under Accounts →
 * ChatGPT · direct), written to a file. Nothing is kept in the ChatGPT account.
 *
 *   npm run gen-gpt -- --prompt "..." [--ref a.png --ref b.jpg] [--aspect 9:16] [--out out.png] [--quality high]
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { codexImage } from '../lib/codex/image';
import { pool } from '../lib/db';

const argv = process.argv.slice(2);
const take = (name: string) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []));
const prompt = take('prompt')[0];
if (!prompt) {
  console.error('usage: npm run gen-gpt -- --prompt "..." [--ref file ...] [--aspect 9:16|1:1|16:9] [--out out.png] [--quality low|medium|high]');
  process.exit(1);
}
(async () => {
  const t0 = Date.now();
  const out = await codexImage({
    prompt,
    aspectRatio: take('aspect')[0] ?? '9:16',
    referenceFiles: take('ref').map((f) => path.resolve(f)),
    quality: (take('quality')[0] as 'low' | 'medium' | 'high' | undefined) ?? 'high',
  });
  const file = path.resolve(take('out')[0] ?? `gen-gpt-${Date.now()}.${out.ext}`);
  await writeFile(file, out.data);
  console.log(`${file} · ${out.size ?? '?'} · ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  await pool.end();
})().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  await pool.end().catch(() => {});
  process.exit(1);
});
