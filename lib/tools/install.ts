import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

/**
 * Download and unzip for the tools the app fetches itself (Real-ESRGAN,
 * pg_dump, yt-dlp): lib/tools/*.ts, the npm setup scripts, and the desktop
 * build (scripts/desktop-vendor.ts). Windows and macOS.
 */

export type ToolPlatform = 'win' | 'mac' | 'linux';

export function toolPlatform(): ToolPlatform {
  return process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
}

export async function download(url: string, file: string, log: (line: string) => void = () => {}): Promise<void> {
  log(`downloading ${url}`);
  await mkdir(path.dirname(file), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: ${res.status} ${url}`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));
}

/**
 * Unzips `zip` into `dir`, only `entries` (zip paths; `*` allowed) when given.
 * Windows: its own bsdtar, called by path (Git's tar reads "C:" as a host).
 * macOS / Linux: unzip, which keeps the symlinks between the .dylib versions.
 */
export async function unzip(zip: string, dir: string, entries: string[] = []): Promise<void> {
  await mkdir(dir, { recursive: true });
  const run = promisify(execFile);
  if (process.platform === 'win32') {
    const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    await run(tar, ['-xf', zip, '-C', dir, ...entries], { maxBuffer: 1 << 26, windowsHide: true });
  } else {
    await run('unzip', ['-q', '-o', zip, ...entries, '-d', dir], { maxBuffer: 1 << 26 });
  }
}

/**
 * Downloaded programs are not executable on macOS / Linux until marked so.
 * macOS on Apple silicon also runs nothing unsigned: a program without a valid
 * signature gets an ad-hoc one (what the installer gives the tools it ships).
 */
export async function makeExecutable(file: string): Promise<void> {
  if (process.platform === 'win32') return;
  await chmod(file, 0o755);
  if (process.platform !== 'darwin') return;
  const run = promisify(execFile);
  await run('xattr', ['-d', 'com.apple.quarantine', file]).catch(() => {});
  const signed = await run('codesign', ['--verify', file]).then(
    () => true,
    () => false,
  );
  if (!signed) await run('codesign', ['--force', '--sign', '-', file]).catch(() => {});
}
