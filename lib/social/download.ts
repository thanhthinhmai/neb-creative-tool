import { and, eq, isNotNull } from 'drizzle-orm';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { db } from '../db';
import { trendLooks, trendVideos } from '../db/schema';
import { FFMPEG } from '../render/ffmpeg';
import { localPath, save } from '../storage';
import { ytdlpPath } from '../tools/ytdlp';
import { isYouTube, refusesUs, restYouTube, youTubeAnswered } from './youTubeRest';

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
/** checkReference waits this long. */
const CHECK_MS = 25_000;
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

/** What the person can do about it. yt-dlp ends most refusals with the same words on cookies, so the reason it gives first decides. */
export function explain(stderr: string): string {
  const s = stderr.toLowerCase();
  const otherwise = 'Pick another video, or download this one where you are signed in and upload the file as the reference.';
  if (s.includes('may not be comfortable') || s.includes('confirm your age') || s.includes('age-restricted')) {
    return `The site marks this video as sensitive and shows it only to signed-in viewers. ${otherwise}`;
  }
  if (refusesUs(s)) {
    return 'The site is refusing downloads from this computer for now. Try again later, or upload the file as the reference.';
  }
  if (s.includes('private') || s.includes('permission to view')) return `This video is private. ${otherwise}`;
  if (s.includes('login') || s.includes('log in') || s.includes('sign in') || s.includes('cookies')) {
    return `The site shows this video only to signed-in viewers. ${otherwise}`;
  }
  if (s.includes('unsupported url')) return 'That site is not supported. Download the video and upload the file instead.';
  if (s.includes('enoent') || s.includes('not recognized')) {
    return 'yt-dlp could not be started. Set YTDLP_PATH, or install it (winget install yt-dlp).';
  }
  const last = stderr.trim().split('\n').filter((l) => l.includes('ERROR')).pop();
  return last ? last.replace(/^ERROR:\s*/, '').slice(0, 300) : 'The download failed.';
}

/** yt-dlp's arguments for the signed-in session of YTDLP_COOKIES / YTDLP_COOKIES_BROWSER, if set. */
export function cookieArgs(): string[] {
  if (process.env.YTDLP_COOKIES) return ['--cookies', process.env.YTDLP_COOKIES];
  return process.env.YTDLP_COOKIES_BROWSER ? ['--cookies-from-browser', process.env.YTDLP_COOKIES_BROWSER] : [];
}

/** Best video up to 1080p-portrait height, plus best audio; one file if that is all there is. */
const FORMAT = 'bv*[height<=1920]+ba/b[height<=1920]/b';

/** Run yt-dlp on one video; a refusal is thrown in words for the person. */
async function run(source: string, args: string[], timeout: number): Promise<void> {
  const ytdlp = await ytdlpPath().catch((e) => {
    throw new Error(`yt-dlp could not be installed: ${e instanceof Error ? e.message : e}`);
  });
  try {
    await exec(ytdlp, ['--no-playlist', '--no-progress', '--no-warnings', '-f', FORMAT, ...args, ...cookieArgs(), source], { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    if (isYouTube(source)) youTubeAnswered();
  } catch (err) {
    const e = err as { stderr?: string; message?: string; code?: string; killed?: boolean };
    const said = e.stderr?.trim() ?? '';
    // The person gets what to do; the site's own words stay in the log.
    console.warn(`[social] ${source} not downloaded: ${(said || e.message || '').slice(0, 600)}`);
    if (isYouTube(source) && refusesUs(said)) restYouTube();
    if (e.killed && !said) throw new SlowError('The site took too long to answer. Try again.');
    // The message repeats the command (link, --cookies), so it is read only when yt-dlp said nothing.
    throw new Error(explain(said || `${e.code ?? ''} ${e.message ?? ''}`));
  }
}

class SlowError extends Error {}

/** The video of a link, saved in `dir`: its path. Throws with a message for the person. */
export async function fetchVideo(link: string, dir: string): Promise<string> {
  await run(
    validateVideoLink(link),
    ['--restrict-filenames', '--merge-output-format', 'mp4', '--ffmpeg-location', FFMPEG, '--max-filesize', String(MAX_BYTES), '--write-info-json', '-o', path.join(dir, 'reference.%(ext)s')],
    TIMEOUT_MS,
  );
  const video = (await readdir(dir)).find((f) => /^reference\.(mp4|webm|mov|mkv)$/i.test(f));
  if (!video) throw new Error('The link had no downloadable video (is it a photo post?).');
  const full = path.join(dir, video);
  if ((await stat(full)).size > MAX_BYTES) throw new Error('The video is over 200MB.');
  return full;
}

/** The file Trends keeps of a video that is ready to clone (lib/sales/watch.ts), if it does. */
async function keptVideo(link: string, brandId: string): Promise<{ file: string; title: string | null } | null> {
  const [k] = await db
    .select({ file: trendLooks.file, title: trendVideos.title })
    .from(trendLooks)
    .leftJoin(trendVideos, and(eq(trendVideos.brandId, trendLooks.brandId), eq(trendVideos.url, trendLooks.url)))
    .where(and(eq(trendLooks.brandId, brandId), eq(trendLooks.url, link), isNotNull(trendLooks.file)))
    .limit(1);
  const file = k?.file ? localPath(k.file) : null;
  return file && existsSync(file) ? { file, title: k.title || null } : null;
}

/**
 * Before a clone a person starts: can its video be had? Asks the site for the video's page only.
 * Throws with the reason; a site that is merely slow passes, the download then waits longer.
 */
export async function checkReference(link: string, brandId: string): Promise<void> {
  const source = validateVideoLink(link);
  if (await keptVideo(source, brandId)) return;
  await run(source, ['--simulate'], CHECK_MS).catch((err) => {
    if (!(err instanceof SlowError)) throw err;
  });
}

export async function downloadReference(link: string, brandId: string): Promise<{ url: string; title: string | null }> {
  const source = validateVideoLink(link);
  const store = async (file: string) =>
    (await save({ data: await readFile(file), ext: path.extname(file).slice(1).toLowerCase(), key: `social-link|${source}|${Date.now()}` })).url;

  // A copy: the kept one goes when the video leaves Trends.
  const kept = await keptVideo(source, brandId);
  const copied = kept && (await store(kept.file).catch(() => null));
  if (kept && copied) return { url: copied, title: kept.title };

  const dir = await mkdtemp(path.join(os.tmpdir(), 'social-download-'));
  try {
    const video = await fetchVideo(source, dir);
    let title: string | null = null;
    try {
      const j = JSON.parse(await readFile(path.join(dir, 'reference.info.json'), 'utf8'));
      title = String(j.title ?? j.description ?? '').slice(0, 200) || null;
    } catch {
      /* the title is a nicety */
    }
    return { url: await store(video), title };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
