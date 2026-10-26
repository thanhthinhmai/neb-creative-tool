/**
 * Local upscaling (Real-ESRGAN): a tiny generated clip, so it runs in seconds
 * even on an integrated GPU. Skips, and says so, when it is not installed.
 * Run: npm run e2e:upscale
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { FFMPEG, run as ffmpeg, probeDuration } from '../lib/render/ffmpeg';
import { localPath, save } from '../lib/storage';
import { upscaleAvailable, upscaleClip } from '../lib/render/upscale';
import { isCancelled, runCancellable } from '../lib/providers/cancel';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
}

function size(file: string): string {
  const out = spawnSync(FFMPEG, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
  return out.match(/, (\d{2,5}x\d{2,5})[, ]/)?.[1] ?? '?';
}

async function main() {
  if (!upscaleAvailable()) {
    console.log('SKIP  Real-ESRGAN is not installed (npm run upscaler:setup)');
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'e2e-upscale-'));
  try {
    // 6 frames of a moving test pattern, 9:16, small.
    const src = path.join(dir, 'src.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=90x160:r=30', '-frames:v', '6', '-pix_fmt', 'yuv420p', src]);
    // Unique per run, so the first call really upscales.
    const clip = (await save({ data: await readFile(src), ext: 'mp4', key: `e2e-upscale|${Date.now()}` })).url;

    const t0 = Date.now();
    const out = await upscaleClip(clip, { w: 180, h: 320 });
    const file = localPath(out)!;
    check('the clip comes back at the asked size', size(file) === '180x320', size(file));
    const [a, b] = [await probeDuration(localPath(clip)!), await probeDuration(file)];
    check('same length, no frame lost or added', Math.abs(a - b) < 0.04, `${a.toFixed(3)}s -> ${b.toFixed(3)}s`);
    console.log(`      (${((Date.now() - t0) / 1000).toFixed(1)}s for 6 frames)`);

    const t1 = Date.now();
    const again = await upscaleClip(clip, { w: 180, h: 320 });
    check('a second call is served from the cache', again === out && Date.now() - t1 < 500, `${Date.now() - t1}ms`);

    // A stop kills the process rather than waiting for it.
    const other = (await save({ data: await readFile(src), ext: 'mp4', key: `e2e-upscale-stop|${Date.now()}` })).url;
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 300);
    let err: unknown = null;
    const t2 = Date.now();
    await runCancellable(ctl.signal, () => upscaleClip(other, { w: 360, h: 640 })).catch((e) => (err = e));
    check('a stop ends the upscale as cancelled', isCancelled(err), err instanceof Error ? err.message : String(err));
    check('…promptly', Date.now() - t2 < 5000, `${Date.now() - t2}ms`);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  process.exitCode = failures ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
