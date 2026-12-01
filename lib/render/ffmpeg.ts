import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { resourcesDir } from '../paths';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';

const exec = promisify(execFile);

/**
 * ffmpeg, bundled with the project rather than assumed on the host.
 *
 * `ffmpeg-static` ships a per-platform binary, so a fresh clone renders without
 * anyone installing anything. The alternative — "install ffmpeg first" — is the
 * kind of setup step that quietly makes a feature unavailable in CI and on
 * every new machine.
 *
 * What it exports is the PATH of that binary, computed from where the package
 * itself sits. Bundled into a Next server build that location is rewritten and
 * the export becomes `\ROOT\node_modules\ffmpeg-static\ffmpeg.exe`, which does
 * not exist — so every route that renders died with ENOENT while the same code
 * run through tsx worked. `serverExternalPackages` in next.config.ts is the
 * real fix; this checks the path is real anyway, because the failure appears
 * far from its cause and only on paths that shell out.
 */
function resolveFfmpeg(): string {
  const packaged = ffmpegPath as unknown as string | null;
  if (packaged && existsSync(packaged)) return packaged;

  const local = path.join(
    resourcesDir(),
    'node_modules',
    'ffmpeg-static',
    process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  );
  if (existsSync(local)) return local;

  // Nothing bundled resolved: fall back to whatever is on PATH, and let the
  // spawn failure name the real problem rather than a rewritten path.
  return 'ffmpeg';
}

export const FFMPEG = resolveFfmpeg();

export class FfmpegError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'FfmpegError';
  }
}

/** Default ceiling for one invocation. A 2-minute ad encodes well inside this. */
const TIMEOUT_MS = Number(process.env.FFMPEG_TIMEOUT_MS ?? 10 * 60 * 1000);

export async function run(
  args: string[],
  opts?: { timeoutMs?: number; cwd?: string },
): Promise<string> {
  try {
    const { stderr } = await exec(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args], {
      timeout: opts?.timeoutMs ?? TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      // Lets a caller run from a directory so filter arguments can reference
      // bare filenames — Windows drive letters inside a filter string need
      // escaping that is easy to get subtly wrong.
      cwd: opts?.cwd,
    });
    return stderr;
  } catch (err) {
    // ffmpeg writes everything to stderr, including on success, so the useful
    // part of a failure is the tail — the head is codec banners.
    const e = err as { stderr?: string; message?: string };
    const stderr = e.stderr ?? '';
    const tail = stderr.trim().split('\n').slice(-8).join('\n');
    throw new FfmpegError(`ffmpeg failed: ${tail || e.message}`, stderr);
  }
}

/** Duration in seconds of a media file, read back from the container. */
export async function probeDuration(file: string): Promise<number> {
  const stderr = await run(['-i', file, '-f', 'null', '-']).catch((e: FfmpegError) => e.stderr);
  const match = /time=(\d+):(\d+):(\d+\.\d+)/g;
  let last: RegExpExecArray | null = null;
  for (let m = match.exec(stderr); m; m = match.exec(stderr)) last = m;
  if (!last) return 0;
  return +last[1] * 3600 + +last[2] * 60 + parseFloat(last[3]);
}

/** A video's frame rate and frame count, read from the container (no decode); fps 0 when it cannot be read. */
export async function probeFrames(file: string): Promise<{ fps: number; seconds: number; frames: number }> {
  // ffmpeg with no output exits non-zero; the stream line is in its stderr either way.
  const stderr = await run(['-i', file]).catch((e: FfmpegError) => e.stderr ?? '');
  const fps = Number(/Video:.*?, (\d+(?:\.\d+)?) fps/.exec(stderr)?.[1] ?? /, (\d+(?:\.\d+)?) tbr/.exec(stderr)?.[1] ?? 0);
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const seconds = d ? +d[1] * 3600 + +d[2] * 60 + parseFloat(d[3]) : 0;
  return { fps, seconds, frames: fps && seconds ? Math.round(fps * seconds) : 0 };
}

/** Pixel dimensions for an aspect ratio, at the height we render to. */
export function frameSize(aspect: string): { w: number; h: number } {
  switch (aspect) {
    case '1:1':
      return { w: 1080, h: 1080 };
    case '16:9':
      return { w: 1920, h: 1080 };
    case '4:5':
      return { w: 1080, h: 1350 };
    default:
      return { w: 1080, h: 1920 };
  }
}
