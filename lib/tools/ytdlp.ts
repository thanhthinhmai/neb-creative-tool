import { execFile } from 'node:child_process';
import { existsSync, statSync, utimesSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { toolsDir } from '../paths';
import { download, makeExecutable, toolPlatform } from './install';

/**
 * Which yt-dlp to run, in this order:
 *   1. YTDLP_PATH;
 *   2. `yt-dlp` on PATH (winget, brew): the machine keeps it updated;
 *   3. the app's own copy in toolsDir(), downloaded the first time a link is
 *      used (the desktop app on a staff computer has nothing installed).
 * The sites change often and yt-dlp ships fixes every few weeks, so the app's
 * own copy updates itself (`yt-dlp -U`) when it is over a week old.
 */

const run = promisify(execFile);
const ASSET: Record<string, string> = { win: 'yt-dlp.exe', mac: 'yt-dlp_macos', linux: 'yt-dlp' };
const LATEST = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
const UPDATE_EVERY_MS = 7 * 24 * 60 * 60_000;

const ownCopy = () => path.join(toolsDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

let onPath: Promise<boolean> | null = null;
let pending: Promise<string> | null = null;

async function prepare(log: (line: string) => void): Promise<string> {
  const set = process.env.YTDLP_PATH?.trim();
  if (set) return set;
  onPath ??= run('yt-dlp', ['--version'], { timeout: 30_000, windowsHide: true }).then(
    () => true,
    () => false,
  );
  if (await onPath) return 'yt-dlp';

  const own = ownCopy();
  if (!existsSync(own)) {
    await download(LATEST + ASSET[toolPlatform()], `${own}.part`, log);
    await rename(`${own}.part`, own);
    await makeExecutable(own);
    log(`yt-dlp installed in ${own}`);
  } else if (Date.now() - statSync(own).mtimeMs > UPDATE_EVERY_MS) {
    // An update that fails (offline, GitHub down) leaves the copy that worked.
    await run(own, ['-U'], { timeout: 120_000, windowsHide: true })
      .then(({ stdout }) => log(`yt-dlp: ${stdout.trim().split('\n').pop()}`))
      .catch((e) => log(`yt-dlp update failed: ${e instanceof Error ? e.message : e}`));
    const now = new Date();
    utimesSync(own, now, now);
  }
  return own;
}

/** The yt-dlp to run; installs or updates the app's own copy first when that is the one. */
export function ytdlpPath(log: (line: string) => void = (l) => console.log(`[yt-dlp] ${l}`)): Promise<string> {
  pending ??= prepare(log).finally(() => {
    pending = null;
  });
  return pending;
}
