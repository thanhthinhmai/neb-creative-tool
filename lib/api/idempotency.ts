import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { apiIdempotency } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';

/**
 * Idempotency-Key for the paid calls (lib/api/paid.ts). An agent that retries
 * a slow request sends the same key again and gets the first answer back
 * instead of starting — and paying for — the work twice.
 *
 *   no header                 → the handler, unchanged
 *   first time                → run it; a 2xx/4xx JSON answer is kept 24 h
 *   same key, same request    → that answer again, with Idempotent-Replayed: true
 *   same key, other request   → 422
 *   same key, still running   → 409 with Retry-After
 * A 5xx, a 429 or a thrown error frees the key, so the call can be tried again.
 * Answers that are not JSON (a stream, a file) are not kept: the key only
 * holds while the work runs.
 *
 * Keys belong to whoever sent them: an API token (`token:<id>`) or a browser
 * session, so two agents cannot read each other's answers.
 */

const KEY_RE = /^[\x20-\x7e]{1,200}$/;
const KEEP_MS = 24 * 3_600_000;
/** A row still "running" after this long was left by a crash or restart: taken over. */
const STALE_RUNNING_MS = 15 * 60_000;
const RETRY_AFTER_S = 5;

let lastSweep = 0;
function sweep() {
  if (Date.now() - lastSweep < 3_600_000) return;
  lastSweep = Date.now();
  void db
    .delete(apiIdempotency)
    .where(lt(apiIdempotency.createdAt, new Date(Date.now() - KEEP_MS)))
    .catch(() => {});
}

/** A digest of the body, read from a clone so the handler still gets the original. */
async function bodyDigest(req: Request): Promise<string> {
  const h = createHash('sha256');
  if (req.method === 'GET' || req.method === 'HEAD' || !req.body) return h.digest('hex');
  const type = (req.headers.get('content-type') ?? '').toLowerCase();
  const copy = req.clone();
  if (type.startsWith('multipart/form-data') || type.startsWith('application/x-www-form-urlencoded')) {
    const form = await copy.formData().catch(() => null);
    if (form) {
      for (const [name, v] of form.entries()) {
        h.update(JSON.stringify(typeof v === 'string' ? [name, v] : [name, { file: v.name, size: v.size, type: v.type }]));
        h.update('\n');
      }
      return h.digest('hex');
    }
  }
  h.update(Buffer.from(await copy.arrayBuffer()));
  return h.digest('hex');
}

const json = (status: number, error: string, headers?: Record<string, string>) => NextResponse.json({ error }, { status, headers });

async function release(id: string) {
  await db.delete(apiIdempotency).where(eq(apiIdempotency.id, id)).catch(() => {});
}

/** Keeps the key held while a streamed or file answer is read, then frees it. */
function releaseWhenRead(res: Response, id: string): Response {
  if (!res.body) {
    void release(id);
    return res;
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    void release(id);
  };
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: end, value } = await reader.read();
        if (end) {
          finish();
          controller.close();
        } else controller.enqueue(value);
      } catch (err) {
        finish();
        controller.error(err);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** Who sent the request: the API token (`token:<id>`) or browser session; null when no one is signed in. */
async function requestOwner(): Promise<string | null> {
  const user = await currentUser();
  return user ? user.sessionId || user.id : null;
}

/**
 * Wrap a route handler so it honours an Idempotency-Key header. The handler's signature is kept.
 * `opts.ownerOf` replaces the signed-in owner lookup (for tests outside a request).
 */
export function withIdempotency<H extends (req: Request, ...rest: never[]) => Response | Promise<Response>>(
  handler: H,
  opts: { ownerOf?: (req: Request) => Promise<string | null> } = {},
): H {
  const wrapped = async (req: Request, ...rest: never[]): Promise<Response> => {
    const key = req.headers.get('idempotency-key');
    if (key === null) return handler(req, ...rest);
    if (!KEY_RE.test(key)) return json(400, 'Idempotency-Key must be 1–200 printable characters.');
    const owner = await (opts.ownerOf ? opts.ownerOf(req) : requestOwner());
    // Not signed in: the handler (or proxy.ts) answers 401; nothing to keep.
    if (!owner) return handler(req, ...rest);
    const method = req.method.toUpperCase();
    const path = new URL(req.url).pathname;
    const requestHash = createHash('sha256').update(`${method} ${path}\n${await bodyDigest(req)}`).digest('hex');
    sweep();

    let id: string | null = null;
    for (let attempt = 0; attempt < 2 && !id; attempt++) {
      const [row] = await db
        .insert(apiIdempotency)
        .values({ owner, key, method, path, requestHash, state: 'running' })
        .onConflictDoNothing({ target: [apiIdempotency.owner, apiIdempotency.key] })
        .returning({ id: apiIdempotency.id });
      if (row) {
        id = row.id;
        break;
      }
      const [prev] = await db
        .select()
        .from(apiIdempotency)
        .where(and(eq(apiIdempotency.owner, owner), eq(apiIdempotency.key, key)));
      if (!prev) continue; // freed in between: try once more
      const age = Date.now() - prev.createdAt.getTime();
      if (age > KEEP_MS || (prev.state === 'running' && age > STALE_RUNNING_MS)) {
        await release(prev.id);
        continue;
      }
      if (prev.requestHash !== requestHash) return json(422, 'This Idempotency-Key was used for a different request.');
      if (prev.state === 'running') return json(409, 'A request with this Idempotency-Key is still running.', { 'Retry-After': String(RETRY_AFTER_S) });
      return NextResponse.json(prev.body, {
        status: prev.status ?? 200,
        headers: { 'Idempotent-Replayed': 'true', ...(prev.contentType ? { 'Content-Type': prev.contentType } : {}) },
      });
    }
    if (!id) return json(409, 'A request with this Idempotency-Key is still running.', { 'Retry-After': String(RETRY_AFTER_S) });

    let res: Response;
    try {
      res = await handler(req, ...rest);
    } catch (err) {
      await release(id);
      throw err;
    }
    if (res.status >= 500 || res.status === 429) {
      await release(id);
      return res;
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!/^application\/(.+\+)?json\b/i.test(contentType) || res.status < 200 || res.status >= 500 || (res.status >= 300 && res.status < 400)) {
      return releaseWhenRead(res, id);
    }
    let body: unknown;
    try {
      body = JSON.parse(await res.clone().text());
    } catch {
      await release(id);
      return res;
    }
    await db
      .update(apiIdempotency)
      .set({ state: 'done', status: res.status, body, contentType })
      .where(eq(apiIdempotency.id, id))
      .catch(() => release(id));
    return res;
  };
  return wrapped as unknown as H;
}
