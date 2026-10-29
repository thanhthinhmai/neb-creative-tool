import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { generatedDir } from '@/lib/paths';

/**
 * Serves public/generated/<name> (APP_DATA_DIR/generated in the desktop app) — the images, clips, renders and voices the
 * app makes while it runs. `next start` only serves files that were in
 * public/ at build time, so anything made later would be a 404; next.config.ts
 * sends /generated/<name> here when no built file matches (a fallback
 * rewrite). Supports Range requests so videos can be scrubbed and resumed.
 *
 * Access is the same as for the static files: /generated/<name> is public in
 * proxy.ts (random 24-character names that nothing lists, shown on share
 * pages); this /api path itself needs a session like any API.
 */

const DIR = generatedDir();

const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const notFound = () => new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });

async function serve(req: Request, name: string, head: boolean): Promise<Response> {
  // One plain file name: no folders, no dot-dot, no hidden files.
  if (!/^[\w][\w.-]*\.[a-z0-9]+$/i.test(name) || name.includes('..')) return notFound();
  const file = path.join(DIR, name);
  const st = await stat(file).catch(() => null);
  if (!st?.isFile()) return notFound();

  const size = st.size;
  const type = TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
  const etag = `"${size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const base: Record<string, string> = {
    'content-type': type,
    'accept-ranges': 'bytes',
    etag,
    'last-modified': st.mtime.toUTCString(),
    // Names are random and never reused for other content, so browsers may keep them.
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  };
  if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: base });

  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.get('range');
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
    }
    if (m[1] === '') {
      // "bytes=-500": the last 500 bytes.
      start = Math.max(0, size - Number(m[2]));
    } else {
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(end, Number(m[2]));
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
    }
    status = 206;
    base['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  base['content-length'] = String(end - start + 1);
  if (head || size === 0) return new Response(null, { status, headers: base });
  const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
  return new Response(body, { status, headers: base });
}

export async function GET(req: Request, ctx: { params: Promise<{ name: string }> }) {
  return serve(req, (await ctx.params).name, false);
}

export async function HEAD(req: Request, ctx: { params: Promise<{ name: string }> }) {
  return serve(req, (await ctx.params).name, true);
}
