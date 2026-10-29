import { createHash } from 'node:crypto';
import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { generatedDir } from './paths';

/**
 * Where generated media lands.
 *
 * The mock providers return `mock://` URLs and never touch a disk. Real ones
 * hand back bytes — ElevenLabs returns base64 audio inline — so something has
 * to persist them and return a URL the browser and ffmpeg can both read.
 *
 * Local disk under `public/generated/` for now. That is genuinely fine for a
 * single-box deployment and terrible for anything horizontally scaled, so the
 * seam is here: swap these for S3/R2 and nothing upstream changes.
 */

const PUBLIC_DIR = generatedDir();
const PUBLIC_PREFIX = '/generated';

export interface SavedFile {
  url: string;
  path: string;
  bytes: number;
  /** true when the identical file already existed and nothing was written. */
  reused: boolean;
}

export function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

export async function save(args: {
  data: Buffer;
  ext: string;
  /** Anything that identifies the inputs; hashed to name the file. */
  key: string;
  /**
   * Metadata that MUST travel with the bytes — written as a sidecar under the
   * same hash and returned by `loadCached`.
   *
   * This exists because of a real desync: audio was content-addressed on
   * (voice, model, speed, text) as though synthesis were deterministic. It is
   * not. A second run with identical inputs produced a 40.3s take, kept the
   * cached 37.9s file, and stored the NEW timings against the OLD audio — so
   * every caption and clip boundary after the drift point was aligned to audio
   * that did not exist. Bytes and timings are now written and read as one unit.
   */
  meta?: unknown;
}): Promise<SavedFile> {
  const hash = hashKey(args.key);
  const ext = args.ext.replace(/^\./, '');
  const name = `${hash}.${ext}`;
  const full = path.join(PUBLIC_DIR, name);
  const url = `${PUBLIC_PREFIX}/${name}`;

  await mkdir(PUBLIC_DIR, { recursive: true });

  let reused = false;
  try {
    await access(full);
    reused = true;
  } catch {
    await writeFile(full, args.data);
  }

  if (args.meta !== undefined) {
    await writeFile(path.join(PUBLIC_DIR, `${hash}.json`), JSON.stringify(args.meta));
  }

  return { url, path: full, bytes: args.data.byteLength, reused };
}

/**
 * A previously saved artefact and its metadata, or null.
 *
 * Callers should use this to skip regenerating entirely rather than
 * regenerating and then discarding the bytes — that is what caused the desync
 * described above, and it also paid the vendor twice for the same thing.
 */
export async function loadCached<T>(
  key: string,
  ext: string,
): Promise<{ url: string; meta: T } | null> {
  const hash = hashKey(key);
  const name = `${hash}.${ext.replace(/^\./, '')}`;
  try {
    await access(path.join(PUBLIC_DIR, name));
    const meta = JSON.parse(
      await readFile(path.join(PUBLIC_DIR, `${hash}.json`), 'utf8'),
    ) as T;
    return { url: `${PUBLIC_PREFIX}/${name}`, meta };
  } catch {
    return null;
  }
}

/** Absolute path for a URL this module produced — ffmpeg needs a real path. */
export function localPath(url: string): string | null {
  if (!url.startsWith(`${PUBLIC_PREFIX}/`)) return null;
  return path.join(PUBLIC_DIR, url.slice(PUBLIC_PREFIX.length + 1));
}

/**
 * Bring a vendor's file onto our disk, and return a URL we own.
 *
 * Vendors hand back a URL on their CDN. Keeping that URL looks like it works —
 * the browser renders it, the editor shows it — and then two things break. The
 * renderer reads bytes with ffmpeg, which cannot fetch https, so every clip it
 * could not open became a black placeholder and the whole export came out
 * empty except the one shot we had built locally. And those URLs expire, so a
 * run that is "ready" quietly becomes a run with no media.
 *
 * Mock URLs and our own URLs pass through untouched, which is why every test
 * stayed green while real runs exported black: the mock providers were already
 * writing to this disk.
 */
export async function persistRemote(url: string, fallbackExt: string): Promise<string> {
  if (!/^https?:\/\//i.test(url)) return url;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not download vendor media (${res.status}): ${url}`);
  const data = Buffer.from(await res.arrayBuffer());

  // Keep the vendor's own extension when the URL carries one: ffmpeg picks a
  // demuxer by content, but a wrong extension makes every later file listing
  // and debugging session lie about what is on disk.
  const fromUrl = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1];
  const saved = await save({ data, ext: fromUrl ?? fallbackExt, key: `vendor:${url}` });
  return saved.url;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/**
 * A file of ours, encoded so a vendor can read it.
 *
 * Reference images are stored on our disk and served from `/generated/...`,
 * which is a URL only this machine can resolve — fal runs on fal's servers and
 * cannot fetch localhost. Verified against the live API: fal accepts a base64
 * data URI in `image_urls` and honours it as a reference, so the bytes travel
 * inside the request and no public bucket is needed.
 *
 * Returns null for anything that is not one of our local files (a fal URL, a
 * mock:// URL), which the caller passes through untouched.
 *
 * Base64 inflates by a third, so images are downscaled on upload rather than
 * here — this runs on every frame of every run.
 */
export async function readAsDataUri(url: string): Promise<string | null> {
  const file = localPath(url);
  if (!file) return null;
  const ext = path.extname(file).slice(1).toLowerCase();
  const mime = MIME_BY_EXT[ext];
  if (!mime) return null;
  const bytes = await readFile(file);
  return `data:${mime};base64,${bytes.toString('base64')}`;
}
