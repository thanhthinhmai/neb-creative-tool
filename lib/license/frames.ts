/**
 * Frame hosting on the license VPS (scripts/license-server.ts): the app puts a
 * start / last frame here and gives a video service (Seedvis) its link instead
 * of the image inline. Seedvis sits behind Cloudflare, and some home lines
 * (Viettel, evenings) upload to Cloudflare at 14-42 KB/s: a 2.6 MB frame inline
 * did not arrive in time. The VPS takes it fast and Seedvis fetches it from
 * there.
 *
 *   PUT /api/frames/<sha256>.<png|jpg|jpeg|webp>   the bytes; Authorization: Bearer
 *       <LICENSE_ADMIN_TOKEN> (the owner's app) or X-CT-Lease (a licensed desktop app)
 *       → 200 { path: "/f/<name>" }
 *   GET /f/<name>   public, served by Caddy straight from the folder (deploy/license/Caddyfile)
 *
 * The name is the content's SHA-256, checked here: the same image is one file,
 * and a link cannot be guessed. A file put again lives on (its time is
 * renewed); files older than FRAMES_KEEP_DAYS (1: Seedvis fetches a frame when the job starts) are deleted every hour.
 *
 * Env: FRAMES_DIR (/frames in Docker; unset = no frame routes), FRAMES_KEEP_DAYS.
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const FRAMES_DIR = process.env.FRAMES_DIR?.trim() ?? '';
const KEEP_MS = (Number(process.env.FRAMES_KEEP_DAYS) || 1) * 86_400_000;
/** The largest frame taken. */
export const MAX_FRAME_BYTES = 25 * 1024 * 1024;
export const FRAME_PATH = /^\/api\/frames\/([0-9a-f]{64}\.(?:png|jpg|jpeg|webp))$/;

const MAGIC: Record<string, (b: Buffer) => boolean> = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

export const framesEnabled = () => Boolean(FRAMES_DIR);

/** Keep one frame (the caller has checked who sent it). */
export async function putFrame(name: string, body: Buffer): Promise<Response> {
  const [hash, ext] = name.split('.');
  if (!body.length) return Response.json({ error: 'No image in the request.' }, { status: 400 });
  if (createHash('sha256').update(body).digest('hex') !== hash)
    return Response.json({ error: 'The name is not the SHA-256 of the bytes.' }, { status: 400 });
  if (!MAGIC[ext]?.(body)) return Response.json({ error: `Not a ${ext} image.` }, { status: 415 });
  const file = path.join(FRAMES_DIR, name);
  const kept = await stat(file).catch(() => null);
  if (kept) {
    const now = new Date();
    await utimes(file, now, now);
  } else {
    const part = `${file}.${process.pid}.${Date.now()}.part`;
    await writeFile(part, body);
    await rename(part, file);
  }
  return Response.json({ path: `/f/${name}` });
}

/** Delete frames past their days (and parts left by a crash). */
export async function sweepFrames(now = Date.now()): Promise<number> {
  let gone = 0;
  for (const f of await readdir(FRAMES_DIR).catch(() => [] as string[])) {
    const file = path.join(FRAMES_DIR, f);
    const s = await stat(file).catch(() => null);
    if (!s?.isFile()) continue;
    const old = f.endsWith('.part') ? now - s.mtimeMs > 3_600_000 : now - s.mtimeMs > KEEP_MS;
    if (old && (await unlink(file).then(() => true, () => false))) gone++;
  }
  return gone;
}

/** The folder, made at start; then a sweep every hour. */
export function startFrames(log: (s: string) => void) {
  if (!framesEnabled()) return;
  mkdirSync(FRAMES_DIR, { recursive: true });
  const sweep = () => sweepFrames().then((n) => n && log(`frames: deleted ${n} old file(s)`));
  void sweep();
  setInterval(sweep, 3_600_000).unref();
}
