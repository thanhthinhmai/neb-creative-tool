import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { FFMPEG } from '../render/ffmpeg';
import { save } from '../storage';
import { ytdlpPath } from '../tools/ytdlp';

const exec = promisify(execFile);

/**
 * Fetch a reference video from a link — Instagram, TikTok, YouTube Shorts,
 * Facebook, X, and anything else yt-dlp knows.
 *
 * yt-dlp: YTDLP_PATH, else the machine's (`winget install yt-dlp`), else the
 * app downloads its own copy and keeps it updated (lib/tools/ytdlp.ts).
 * Merging the separate video and audio streams uses the project's own ffmpeg.
 *
 * Some posts need a logged-in session. YTDLP_COOKIES points at a cookies.txt
 * exported from a browser where you are logged in; YTDLP_COOKIES_BROWSER
 * (e.g. "firefox") reads them straight from that browser instead.
 *
 * For reference only: the clone uses the video's structure, never its footage.
 */

const TIMEOUT_MS = Number(process.env.YTDLP_TIMEOUT_MS ?? 180_000);
const MAX_BYTES = 200 * 1024 * 1024;

/** A link the downloader may be pointed at: http(s) only, no local or private hosts. */
export function validateVideoLink(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('That is not a link. Paste the full address, starting with https://');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http(s) links are supported.');
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    /^(127|10|0)\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '[::1]'
  ) {
    throw new Error('Links to local or private addresses are not allowed.');
  }
  return url.toString();
}

function explain(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes('login') || s.includes('cookies') || s.includes('private') || s.includes('rate-limit')) {
    return (
      'The site wants a logged-in session for this post. Export cookies.txt from a browser where you are ' +
      'logged in and set YTDLP_COOKIES in .env.local, or download the video and upload the file instead.'
    );
  }
  if (s.includes('unsupported url')) return 'That site is not supported. Download the video and upload the file instead.';
  if (s.includes('enoent') || s.includes('not recognized')) {
    return 'yt-dlp could not be started. Set YTDLP_PATH, or install it (winget install yt-dlp).';
  }
  const last = stderr.trim().split('\n').filter((l) => l.includes('ERROR')).pop();
  return last ? last.replace(/^ERROR:\s*/, '').slice(0, 300) : 'The download failed.';
}

export async function downloadReference(link: string): Promise<{ url: string; title: string | null }> {
  const source = validateVideoLink(link);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-download-'));
  try {
    const args = [
      '--no-playlist',
      '--no-progress',
      '--no-warnings',
      '--restrict-filenames',
      // Best video up to 1080p-portrait height, plus best audio; one file if that is all there is.
      '-f', 'bv*[height<=1920]+ba/b[height<=1920]/b',
      '--merge-output-format', 'mp4',
      '--ffmpeg-location', FFMPEG,
      '--max-filesize', String(MAX_BYTES),
      '--write-info-json',
      '-o', path.join(dir, 'reference.%(ext)s'),
    ];
    if (process.env.YTDLP_COOKIES) args.push('--cookies', process.env.YTDLP_COOKIES);
    else if (process.env.YTDLP_COOKIES_BROWSER) args.push('--cookies-from-browser', process.env.YTDLP_COOKIES_BROWSER);
    args.push(source);

    const ytdlp = await ytdlpPath().catch((e) => {
      throw new Error(`yt-dlp could not be installed: ${e instanceof Error ? e.message : e}`);
    });
    try {
      await exec(ytdlp, args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    } catch (err) {
      const e = err as { stderr?: string; message?: string; code?: string };
      throw new Error(explain(`${e.stderr ?? ''}\n${e.code ?? ''} ${e.message ?? ''}`));
    }

    const files = await readdir(dir);
    const video = files.find((f) => /^reference\.(mp4|webm|mov|mkv)$/i.test(f));
    if (!video) throw new Error('The link had no downloadable video (is it a photo post?).');
    const full = path.join(dir, video);
    if ((await stat(full)).size > MAX_BYTES) throw new Error('The video is over 200MB.');

    let title: string | null = null;
    const info = files.find((f) => f.endsWith('.info.json'));
    if (info) {
      try {
        const j = JSON.parse(await readFile(path.join(dir, info), 'utf8'));
        title = String(j.title ?? j.description ?? '').slice(0, 200) || null;
      } catch {
        /* the title is a nicety */
      }
    }

    const ext = path.extname(video).slice(1).toLowerCase();
    const saved = await save({ data: await readFile(full), ext, key: `social-link|${source}|${Date.now()}` });
    return { url: saved.url, title };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
