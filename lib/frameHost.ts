/**
 * A start / last frame as a video service (Seedvis) takes it best: a link on
 * our VPS when we can put it there, else the image inline, made small.
 *
 * Why: Seedvis is behind Cloudflare, and some home lines (Viettel, evenings)
 * upload to Cloudflare at 14-42 KB/s, so a 2.6 MB PNG inline did not arrive in
 * time. The license VPS (deploy/license, lib/license/frames.ts) takes the file
 * fast, and Seedvis fetches it from there: the request it gets is a few KB.
 *
 *   server   FRAME_HOST_URL ("off" = never), else CT_FRAME_HOST (the desktop app
 *            sets it to its license server), else LICENSE_ADMIN_URL (the owner's app)
 *   who      LICENSE_ADMIN_TOKEN (the owner's app), else the desktop app's lease
 *            (the CT_LICENSE_GATE file, lib/license/gate.ts)
 *
 * The file's name there is its SHA-256: the same frame goes up again after 6 hours
 * per process, and the link cannot be guessed. The VPS keeps frames 1 day.
 * Nothing set, or the VPS down: the frame goes inline as before, as a JPEG at
 * most 1920 px on its long side (q90) when the file is over 1 MB.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localPath, readAsDataUri } from './storage';

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
/** How long a frame put up is reused without putting it again (the VPS keeps it 1 day). */
const REUSE_MS = 6 * 3_600_000;
const PUT_TIMEOUT_MS = Number(process.env.FRAME_HOST_TIMEOUT_MS) || 120_000;
/** Uploads at once. */
const AT_ONCE = 4;
/** Inline frames over this are sent as a smaller JPEG. */
const INLINE_MAX_BYTES = 1024 * 1024;

const clean = (u: string | undefined) => u?.trim().replace(/\/+$/, '') || '';

function server(): string {
  const set = clean(process.env.FRAME_HOST_URL);
  if (set.toLowerCase() === 'off') return '';
  return set || clean(process.env.CT_FRAME_HOST) || clean(process.env.LICENSE_ADMIN_URL);
}

function credentials(): Record<string, string> | null {
  const token = process.env.LICENSE_ADMIN_TOKEN?.trim();
  if (token) return { Authorization: `Bearer ${token}` };
  const gate = process.env.CT_LICENSE_GATE?.trim();
  if (!gate) return null;
  try {
    const lease = (JSON.parse(readFileSync(gate, 'utf8')) as { lease?: string | null }).lease;
    return lease ? { 'X-CT-Lease': lease } : null;
  } catch {
    return null;
  }
}

/** Whether frames go to the VPS (a server and a way to sign in). */
export const frameHostOn = () => Boolean(server() && credentials());

const done = new Map<string, { url: string; at: number }>();
const going = new Map<string, Promise<string | null>>();
let running = 0;
const queue: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((r) => queue.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.();
  }
}

async function put(base: string, name: string, bytes: Buffer, type: string): Promise<string> {
  const who = credentials();
  if (!who) throw new Error('no admin token or license lease');
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${base}/api/frames/${name}`, {
        method: 'PUT',
        headers: { ...who, 'content-type': type },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(PUT_TIMEOUT_MS),
      });
      const text = await res.text();
      if (!res.ok) {
        // A refusal is not fixed by trying again.
        if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(`${res.status} ${text.slice(0, 200)}`), { final: true });
        throw new Error(`${res.status} ${text.slice(0, 200)}`);
      }
      const p = (JSON.parse(text) as { path?: string }).path;
      if (!p?.startsWith('/f/')) throw new Error(`unexpected answer ${text.slice(0, 200)}`);
      return `${base}${p}`;
    } catch (e) {
      last = e;
      if ((e as { final?: boolean }).final) break;
    }
  }
  throw last;
}

/** A public link to one of our files on the VPS, or null (not ours, frame hosting off, the VPS refused or is down). */
export async function hostedFrame(url: string): Promise<string | null> {
  const base = server();
  const file = localPath(url);
  if (!base || !file || !credentials()) return null;
  const ext = path.extname(file).slice(1).toLowerCase();
  const type = TYPES[ext];
  if (!type) return null;
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    return null;
  }
  const name = `${createHash('sha256').update(bytes).digest('hex')}.${ext}`;
  const key = `${base} ${name}`;
  const seen = done.get(key);
  if (seen && Date.now() - seen.at < REUSE_MS) return seen.url;
  const already = going.get(key);
  if (already) return already;
  const started = Date.now();
  const p = slot(() => put(base, name, bytes, type))
    .then((link) => {
      done.set(key, { url: link, at: Date.now() });
      console.log(`frame-host: ${path.basename(file)} (${Math.round(bytes.length / 1024)} KB) up in ${Date.now() - started} ms`);
      return link;
    })
    .catch((e) => {
      console.warn(`frame-host: ${path.basename(file)} could not go to ${base}, sent inline: ${e instanceof Error ? e.message : e}`);
      return null;
    })
    .finally(() => going.delete(key));
  going.set(key, p);
  return p;
}

/**
 * One of our files inline, as a data URI: over 1 MB as a JPEG at most 1920 px
 * on its long side (enough for 1080p, 9:16 too), q90, made once and kept in
 * the temp folder. Null for anything not ours.
 */
export async function compactDataUri(url: string): Promise<string | null> {
  const file = localPath(url);
  if (!file) return null;
  const bytes = await readFile(file).catch(() => null);
  if (!bytes) return null;
  if (bytes.length <= INLINE_MAX_BYTES) return readAsDataUri(url);
  const out = path.join(os.tmpdir(), 'ct-inline-frames', `${createHash('sha256').update(bytes).digest('hex')}.jpg`);
  let small = await readFile(out).catch(() => null);
  if (!small) {
    try {
      const sharp = (await import('sharp')).default;
      small = await sharp(bytes)
        .rotate()
        .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 90, mozjpeg: true })
        .toBuffer();
      await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, small);
    } catch (e) {
      console.warn(`frame-host: could not make ${path.basename(file)} smaller, sent as it is: ${e instanceof Error ? e.message : e}`);
      return readAsDataUri(url);
    }
  }
  return `data:image/jpeg;base64,${small.toString('base64')}`;
}

/** A frame for a video service: a VPS link, else our file inline (small), else the url as given (already a link). */
export async function frameForService(url: string): Promise<string> {
  return (await hostedFrame(url)) ?? (await compactDataUri(url)) ?? url;
}
