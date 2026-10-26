import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { run as ffmpeg, FFMPEG } from './ffmpeg';
import { loadCached, localPath, save } from '../storage';
import { activeSignal, Cancelled, throwIfCancelled } from '../providers/cancel';

/**
 * Upscaling on this machine: Real-ESRGAN (ncnn-vulkan), free, no vendor.
 *
 * The video models deliver 720p; the export is 1080p. Scaled by ffmpeg alone
 * the clip is soft — edges, lettering and fabric weave blur. Real-ESRGAN
 * redraws the detail at 2× (1440×2560 from 720×1280), then ffmpeg brings it
 * down to the export size, which keeps it sharp without the 2× file.
 *
 * realesr-animevideov3 is the build's video model: the light one, made to
 * keep frames steady over time. x4plus is sharper on photographs but several
 * times slower, and on an integrated GPU a short clip already takes minutes.
 *
 * Installed by `npm run upscaler:setup`. Without it, nothing is upscaled and
 * the export is what it was (upscaleAvailable() says which).
 */
export const UPSCALER_DIR =
  process.env.UPSCALER_DIR ??
  path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share'), 'creative-tool', 'upscaler');

const EXE = process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan';
export const UPSCALE_MODEL = process.env.UPSCALE_MODEL ?? 'realesr-animevideov3';
const UPSCALE_VERSION = 'v1';

/** The installed binary, wherever the release zip put it (it unpacks flat or in a folder). */
export function upscalerBinary(): string | null {
  if (!existsSync(UPSCALER_DIR)) return null;
  const direct = path.join(UPSCALER_DIR, EXE);
  if (existsSync(direct)) return direct;
  for (const entry of readdirSync(UPSCALER_DIR, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(path.join(UPSCALER_DIR, entry.name, EXE))) {
      return path.join(UPSCALER_DIR, entry.name, EXE);
    }
  }
  return null;
}

export function upscaleAvailable(): boolean {
  return upscalerBinary() !== null;
}

/** Runs the binary; a stop (lib/providers/cancel.ts) kills it rather than waiting minutes. */
function esrgan(args: string[]): Promise<void> {
  const bin = upscalerBinary();
  if (!bin) return Promise.reject(new Error('Real-ESRGAN is not installed: run npm run upscaler:setup'));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: path.dirname(bin), windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)));
    const signal = activeSignal();
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(new Cancelled());
      // The tool reports a missing GPU as text and still exits 0 on some builds.
      if (code !== 0 || /vkCreateInstance failed|invalid gpu device/i.test(stderr)) {
        return reject(new Error(`upscale failed (exit ${code}): ${stderr.trim().split('\n').slice(-3).join(' ')}`));
      }
      resolve();
    });
  });
}

async function probeFps(file: string): Promise<number> {
  // ffmpeg prints the stream line on stderr with no output file: "…, 24 fps, …".
  const out = await new Promise<string>((resolve) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-i', file], { windowsHide: true });
    let s = '';
    child.stderr.on('data', (d) => (s += d));
    child.on('close', () => resolve(s));
    child.on('error', () => resolve(''));
  });
  const m = out.match(/(\d+(?:\.\d+)?) fps/);
  return m ? Number(m[1]) : 30;
}

/**
 * The clip at (w, h), its detail redrawn by Real-ESRGAN. Cached by clip and
 * size: an export run twice upscales once. Audio is dropped — the export lays
 * its own soundtrack, and the clips it upscales have none.
 */
export async function upscaleClip(videoUrl: string, size: { w: number; h: number }): Promise<string> {
  const file = localPath(videoUrl);
  if (!file) throw new Error('The clip is not stored locally.');
  const key = `upscale:${UPSCALE_VERSION}|${UPSCALE_MODEL}|${videoUrl}|${size.w}x${size.h}`;
  // Checked before the work, not after: the work is minutes long.
  const cached = await loadCached<{ model: string }>(key, 'mp4');
  if (cached) return cached.url;
  throwIfCancelled();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'upscale-'));
  try {
    const frames = path.join(dir, 'in');
    const big = path.join(dir, 'out');
    await mkdir(frames);
    await mkdir(big);
    const fps = await probeFps(file);
    await ffmpeg(['-i', file, '-an', '-vsync', '0', path.join(frames, '%05d.png')]);
    throwIfCancelled();
    await esrgan(['-i', frames, '-o', big, '-n', UPSCALE_MODEL, '-s', '2', '-f', 'png']);
    const out = path.join(dir, 'up.mp4');
    await ffmpeg([
      '-framerate', String(fps),
      '-i', path.join(big, '%05d.png'),
      // Lanczos down to the export size, cropped to fill it as render.ts does.
      '-vf', `scale=${size.w}:${size.h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${size.w}:${size.h},setsar=1`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'medium',
      out,
    ]);
    throwIfCancelled();
    return (
      await save({
        data: await readFile(out),
        ext: 'mp4',
        key,
        meta: { model: UPSCALE_MODEL },
      })
    ).url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
