/**
 * npm run license:server — the license server on its own, without Next: the
 * public license routes (lib/license/http.ts) and, behind LICENSE_ADMIN_TOKEN,
 * the key management that Settings › Licenses calls from the owner's app
 * (lib/license/admin.ts, lib/license/remote.ts). It runs on the license VPS
 * (deploy/license: Docker, Caddy in front for HTTPS) as one bundled file
 * (npm run license:bundle → deploy/license/dist/license-server.cjs).
 *
 *   GET    /health                                   up, and the database answers
 *   POST   /api/license/lease                        activate / renew
 *   GET    /api/license/releases[/name]              new versions (X-CT-Lease)
 *   GET    /admin/licenses                           ┐
 *   POST   /admin/licenses                           │ Authorization: Bearer <LICENSE_ADMIN_TOKEN>
 *   PATCH  /admin/licenses/<id>                      │ (at least 32 characters; unset = no /admin)
 *   DELETE /admin/licenses/<id>                      │
 *   DELETE /admin/licenses/<id>/devices/<deviceId>   ┘
 *   PUT    /api/frames/<sha256>.<ext>                a start / last frame for a video service
 *                                                    (admin token or X-CT-Lease; lib/license/frames.ts)
 * Everything else: 404. The license tables are made at start when missing.
 *
 * Env: DATABASE_URL, LICENSE_SIGNING_KEY, GITHUB_RELEASES_TOKEN, LICENSE_ADMIN_TOKEN,
 * LICENSE_PORT (3300), LICENSE_HOST (127.0.0.1; 0.0.0.0 inside Docker),
 * FRAMES_DIR (unset = no frame route), FRAMES_KEEP_DAYS (1).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { sql } from 'drizzle-orm';
import { db } from '../lib/db';
import { adminCreate, adminDelete, adminList, adminRemoveDevice, adminUpdate } from '../lib/license/admin';
import { FRAME_PATH, framesEnabled, MAX_FRAME_BYTES, putFrame, startFrames } from '../lib/license/frames';
import { leaseHandler, releaseFileHandler, releasesHandler } from '../lib/license/http';
import { issuerEnabled, leaseInGoodStanding } from '../lib/license/issuer';
import { ensureLicenseTables } from '../lib/license/tables';

const PORT = Number(process.env.LICENSE_PORT) || 3300;
const HOST = process.env.LICENSE_HOST?.trim() || '127.0.0.1';
const MAX_BODY = 16 * 1024;
const ADMIN_TOKEN = process.env.LICENSE_ADMIN_TOKEN?.trim() ?? '';

if (!issuerEnabled()) {
  console.error('license-server: LICENSE_SIGNING_KEY is not set; nothing to hand out.');
  process.exit(1);
}
if (ADMIN_TOKEN && ADMIN_TOKEN.length < 32) {
  console.error('license-server: LICENSE_ADMIN_TOKEN must be at least 32 characters.');
  process.exit(1);
}

const digest = (s: string) => createHash('sha256').update(s).digest();
const adminOk = (h: Headers) => {
  if (!ADMIN_TOKEN) return false;
  const m = /^Bearer\s+(.+)$/i.exec(h.get('authorization') ?? '');
  return Boolean(m) && timingSafeEqual(digest(m![1].trim()), digest(ADMIN_TOKEN));
};

// Wrong admin tokens from one address: a few, then a pause.
const adminMisses = new Map<string, number[]>();

async function admin(req: Request, path: string, ip: string): Promise<Response> {
  const now = Date.now();
  const recent = (adminMisses.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  if (recent.length >= 10) return Response.json({ error: 'Too many wrong tokens. Wait 10 minutes.' }, { status: 429 });
  if (!adminOk(req.headers)) {
    adminMisses.set(ip, [...recent, now]);
    return Response.json({ error: 'Wrong or missing admin token.' }, { status: 401 });
  }
  const body = req.method === 'POST' || req.method === 'PATCH' ? await req.json().catch(() => ({})) : undefined;
  if (path === '/admin/licenses') {
    if (req.method === 'GET') return adminList();
    if (req.method === 'POST') return adminCreate(body, null);
  }
  let m = /^\/admin\/licenses\/([^/]+)$/.exec(path);
  if (m) {
    if (req.method === 'PATCH') return adminUpdate(decodeURIComponent(m[1]), body);
    if (req.method === 'DELETE') return adminDelete(decodeURIComponent(m[1]));
  }
  m = /^\/admin\/licenses\/([^/]+)\/devices\/([^/]+)$/.exec(path);
  if (m && req.method === 'DELETE') return adminRemoveDevice(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  return Response.json({ error: 'Not found.' }, { status: 404 });
}

/** A frame from the owner's app (admin token) or a licensed desktop app (its lease). */
async function frame(req: Request, name: string, ip: string): Promise<Response> {
  const now = Date.now();
  const recent = (adminMisses.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  if (recent.length >= 10) return Response.json({ error: 'Too many wrong tokens. Wait 10 minutes.' }, { status: 429 });
  const ok = adminOk(req.headers) || (await leaseInGoodStanding(req.headers.get('x-ct-lease')).catch(() => false));
  if (!ok) {
    adminMisses.set(ip, [...recent, now]);
    return Response.json({ error: 'No valid license or admin token.' }, { status: 401 });
  }
  return putFrame(name, Buffer.from(await req.arrayBuffer()));
}

async function route(req: Request, path: string, ip: string): Promise<Response> {
  if (path === '/health' && req.method === 'GET') {
    const ok = await db
      .execute(sql`select 1`)
      .then(() => true)
      .catch(() => false);
    return Response.json({ ok }, { status: ok ? 200 : 503 });
  }
  if (path === '/api/license/lease' && req.method === 'POST') return leaseHandler(req);
  if (path === '/api/license/releases' && req.method === 'GET') return releasesHandler(req);
  const m = /^\/api\/license\/releases\/([^/]+)$/.exec(path);
  if (m && req.method === 'GET') return releaseFileHandler(req, decodeURIComponent(m[1]));
  if (path.startsWith('/admin/') && ADMIN_TOKEN) return admin(req, path, ip);
  const f = FRAME_PATH.exec(path);
  if (f && req.method === 'PUT' && framesEnabled()) return frame(req, f[1], ip);
  return Response.json({ error: 'Not found.' }, { status: 404 });
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url ?? '/', 'http://license.local');
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    const limit = FRAME_PATH.test(url.pathname) ? MAX_FRAME_BYTES : MAX_BODY;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > limit) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(c as Buffer);
    }
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    // Behind Caddy the caller is in X-Forwarded-For; reached directly, it is the socket's address.
    if (!headers.has('x-forwarded-for')) headers.set('x-real-ip', req.socket.remoteAddress ?? '');
    const ip = (headers.get('x-forwarded-for') ?? headers.get('x-real-ip') ?? '').split(',')[0].trim() || 'unknown';
    const hasBody = chunks.length > 0 && req.method !== 'GET' && req.method !== 'HEAD';
    const request = new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
    const r = await route(request, url.pathname, ip);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body && req.method !== 'HEAD') Readable.fromWeb(r.body as import('node:stream/web').ReadableStream).pipe(res);
    else res.end();
    if (url.pathname !== '/health') console.log(`${new Date().toISOString()} ${ip} ${req.method} ${url.pathname} ${r.status} ${Date.now() - started}ms`);
  } catch (e) {
    console.error(`${new Date().toISOString()} ${req.method} ${url.pathname} failed: ${e instanceof Error ? e.message : e}`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'The license server failed.' }));
  }
});

(async () => {
  // The database may still be starting (Docker): try for a minute.
  for (let i = 0; ; i++) {
    try {
      await ensureLicenseTables();
      break;
    } catch (e) {
      if (i >= 30) throw e;
      console.log(`license-server: waiting for the database (${e instanceof Error ? e.message : e})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  startFrames((s) => console.log(`${new Date().toISOString()} ${s}`));
  server.listen(PORT, HOST, () =>
    console.log(`license-server: on http://${HOST}:${PORT}${ADMIN_TOKEN ? ', /admin on' : ', /admin off'}${framesEnabled() ? ', /api/frames on' : ''}`),
  );
})();
