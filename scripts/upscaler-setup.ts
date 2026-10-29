/**
 * Installs Real-ESRGAN (lib/tools/upscaler.ts) for local upscaling. Outside the
 * project, next to the browser profiles, so a clean checkout stays small.
 * Runs once; again to reinstall.
 * Run: npm run upscaler:setup [-- --dir <folder>]   (default UPSCALER_DIR, see lib/paths.ts)
 */
import path from 'node:path';
import { UPSCALER_DIR } from '../lib/render/upscale';
import { installUpscaler } from '../lib/tools/upscaler';

const i = process.argv.indexOf('--dir');
const dir = i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : UPSCALER_DIR;

installUpscaler(dir).catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
