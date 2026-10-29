import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { upscalerBinary } from '../render/upscale';
import { download, makeExecutable, toolPlatform, unzip } from './install';

/**
 * Real-ESRGAN (ncnn-vulkan build, official release) for local upscaling:
 * lib/render/upscale.ts. The same release has Windows and macOS builds; the
 * macOS one is a universal binary (Intel and Apple Silicon, Metal via MoltenVK).
 */
const RELEASE = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424';
const ZIP: Record<string, string> = { win: `${RELEASE}-windows.zip`, mac: `${RELEASE}-macos.zip`, linux: `${RELEASE}-ubuntu.zip` };

export async function installUpscaler(dir: string, log: (line: string) => void = console.log): Promise<string> {
  await mkdir(dir, { recursive: true });
  const zip = path.join(dir, 'realesrgan.zip');
  try {
    await download(ZIP[toolPlatform()], zip, log);
    await unzip(zip, dir);
  } finally {
    await rm(zip, { force: true });
  }
  const bin = upscalerBinary(dir);
  if (!bin) throw new Error(`installed, but no realesrgan-ncnn-vulkan under ${dir}`);
  await makeExecutable(bin);
  log(`installed: ${bin}`);
  return bin;
}
