/**
 * Fetches the tools the desktop app ships, for this computer's OS and CPU, into
 * desktop/vendor/<platform>-<arch>/ (packed into the installer as resources/vendor):
 *   pgtools/    pg_dump, pg_restore, psql 16 (backups)     lib/tools/pgtools.ts
 *   upscaler/   Real-ESRGAN                                lib/tools/upscaler.ts
 * ffmpeg and Claude Code come from node_modules (per-OS packages), and yt-dlp
 * is downloaded by the app on first use so it can keep itself updated.
 * Build each OS on that OS (the GitHub Actions matrix in phase 6).
 * Run: npm run desktop:vendor [-- --force]
 */
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { upscalerBinary } from '../lib/render/upscale';
import { installPgTools, pgToolsBin } from '../lib/tools/pgtools';
import { installUpscaler } from '../lib/tools/upscaler';

const force = process.argv.includes('--force');
const root = path.join(process.cwd(), 'desktop', 'vendor', `${process.platform}-${process.arch}`);

async function step(name: string, dir: string, present: () => boolean, install: () => Promise<unknown>) {
  if (present() && !force) return console.log(`${name}: already in ${dir}`);
  if (existsSync(dir)) await rm(dir, { recursive: true, force: true });
  await install();
}

async function main() {
  const pg = path.join(root, 'pgtools');
  const up = path.join(root, 'upscaler');
  await step('pg_dump', pg, () => !!pgToolsBin(pg), () => installPgTools(pg));
  await step('Real-ESRGAN', up, () => !!upscalerBinary(up), () => installUpscaler(up));
  console.log(`desktop: tools in ${root}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
