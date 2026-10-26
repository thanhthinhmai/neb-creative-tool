/**
 * Installs Real-ESRGAN (ncnn-vulkan build, official release) for local
 * upscaling: lib/render/upscale.ts. Outside the project, next to the browser
 * profiles, so a clean checkout stays small. Runs once; again to reinstall.
 * Run: npm run upscaler:setup
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { UPSCALER_DIR, upscalerBinary } from '../lib/render/upscale';

const RELEASE =
  'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip';

async function main() {
  if (process.platform !== 'win32') throw new Error('This installer fetches the Windows build; get the build for your OS from the same release.');
  await mkdir(UPSCALER_DIR, { recursive: true });
  const zip = path.join(UPSCALER_DIR, 'realesrgan.zip');
  console.log(`downloading ${RELEASE}`);
  const res = await fetch(RELEASE);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  await writeFile(zip, Buffer.from(await res.arrayBuffer()));
  // Windows 10+ ships bsdtar, which reads zip. Called by path: a Git-for-Windows
  // tar earlier on PATH reads "C:" as a remote host.
  const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  await promisify(execFile)(tar, ['-xf', zip, '-C', UPSCALER_DIR]);
  await rm(zip, { force: true });
  const bin = upscalerBinary();
  if (!bin || !existsSync(bin)) throw new Error(`installed, but no realesrgan-ncnn-vulkan.exe under ${UPSCALER_DIR}`);
  console.log(`installed: ${bin}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
