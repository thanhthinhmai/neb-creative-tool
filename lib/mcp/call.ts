/**
 * How the MCP tools reach the app: over HTTP, to the app's own /api routes,
 * with the caller's own Authorization header (or session cookie). So every
 * rule of the API — sign-in, owner-only, brand checks, what a token may
 * spend, rate limits, logging, Idempotency-Key — applies to an agent exactly
 * as it does to a direct call. Nothing here touches the database.
 */

export interface CallContext {
  /** The app itself, as seen from this process (loopback on the port the request came in on). */
  origin: string;
  /** Headers forwarded from the MCP request: authorization, cookie, x-forwarded-for. */
  headers: Record<string, string>;
  /** Aborted when the MCP request is dropped, so a running call (a chat reply) stops too. */
  signal?: AbortSignal;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface CallInput {
  method: Method;
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** JSON body. */
  json?: unknown;
  /** multipart/form-data body: a field with an array is sent once per item. File fields take http(s) URLs as text. */
  form?: Record<string, string | number | boolean | (string | number | boolean)[] | undefined | null>;
  idempotencyKey?: string;
}

export interface SseSummary {
  /** Every "text" delta joined, in order. */
  text: string;
  /** The other events, in order (text events left out); at most the last 50. */
  events: Record<string, unknown>[];
  eventCount: number;
}

export interface CallResult {
  status: number;
  contentType: string;
  /** Parsed JSON, the text, the SSE summary, or a note for a binary file. */
  body: unknown;
  /** What kind of body: json, text, sse or binary. */
  kind: 'json' | 'text' | 'sse' | 'binary' | 'empty';
}

export class PathError extends Error {}

/**
 * The URL to call, or PathError: only paths under /api/, never /api/mcp
 * itself (no loops), no other host, no dot segments.
 */
export function apiUrl(ctx: CallContext, path: string, query?: CallInput['query']): URL {
  const p = String(path ?? '').trim();
  if (!p.startsWith('/api/')) throw new PathError('path must start with /api/ (for example /api/runs).');
  if (/\/\.\.?(\/|$|\?)|\\|%2e%2e|%2f|%5c/i.test(p)) throw new PathError('path must not contain dot segments or encoded slashes.');
  const url = new URL(p, ctx.origin);
  if (url.origin !== new URL(ctx.origin).origin || !url.pathname.startsWith('/api/')) throw new PathError('path must stay under /api/ on this app.');
  if (/^\/api\/mcp(\/|$)/i.test(url.pathname)) throw new PathError('/api/mcp is this MCP server itself; call the API routes instead.');
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  return url;
}

function parseSse(raw: string): SseSummary {
  let text = '';
  const events: Record<string, unknown>[] = [];
  let count = 0;
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    count++;
    let ev: unknown;
    try {
      ev = JSON.parse(data);
    } catch {
      ev = { data };
    }
    const e = (ev && typeof ev === 'object' ? ev : { data: ev }) as Record<string, unknown>;
    if (e.type === 'text' && typeof e.delta === 'string') text += e.delta;
    else events.push(e);
  }
  return { text, events: events.slice(-50), eventCount: count };
}

/** Call one API route as the MCP caller. Throws PathError for a refused path; network errors throw too. */
export async function callApi(ctx: CallContext, input: CallInput): Promise<CallResult> {
  const url = apiUrl(ctx, input.path, input.query);
  const headers: Record<string, string> = { ...ctx.headers, accept: 'application/json, text/event-stream;q=0.9, */*;q=0.1' };
  if (input.idempotencyKey) headers['idempotency-key'] = input.idempotencyKey;
  let body: BodyInit | undefined;
  if (input.form) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(input.form)) {
      if (v === undefined || v === null) continue;
      for (const item of Array.isArray(v) ? v : [v]) fd.append(k, String(item));
    }
    body = fd;
  } else if (input.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(input.json);
  }

  const res = await fetch(url, { method: input.method, headers, body, redirect: 'manual', signal: ctx.signal, cache: 'no-store' });
  const contentType = res.headers.get('content-type') ?? '';
  const ct = contentType.toLowerCase();

  if (ct.includes('text/event-stream')) {
    // Read to the end (a chat reply streams for up to 5 minutes).
    return { status: res.status, contentType, kind: 'sse', body: parseSse(await res.text()) };
  }
  if (ct.includes('json')) {
    const raw = await res.text();
    try {
      return { status: res.status, contentType, kind: 'json', body: raw ? JSON.parse(raw) : null };
    } catch {
      return { status: res.status, contentType, kind: 'text', body: raw };
    }
  }
  if (ct.startsWith('text/') || ct.includes('xml') || ct.includes('javascript')) {
    return { status: res.status, contentType, kind: 'text', body: await res.text() };
  }
  if (res.status === 204 || res.status === 304 || (!ct && res.headers.get('content-length') === '0')) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, contentType, kind: 'empty', body: null };
  }
  // A file (image, video, ZIP …): not read into the answer. Its URL is what the agent can hand on.
  await res.body?.cancel().catch(() => {});
  return {
    status: res.status,
    contentType,
    kind: 'binary',
    body: {
      note: 'Binary file, not included. Open the URL with the same Authorization header to download it.',
      url: url.pathname + url.search,
      contentType,
      contentLength: res.headers.get('content-length'),
      contentDisposition: res.headers.get('content-disposition'),
    },
  };
}

/** The context for one MCP request: loopback on the port it came in on, its auth headers forwarded. */
export function contextFor(req: Request): CallContext {
  const u = new URL(req.url);
  const port = u.port || process.env.PORT || (u.protocol === 'https:' ? '443' : '80');
  // Loopback, not the Host header: a forged Host cannot point the calls (and the token) at another server.
  const origin = process.env.MCP_SELF_ORIGIN || `${u.protocol}//127.0.0.1:${port}`;
  const headers: Record<string, string> = {};
  for (const h of ['authorization', 'cookie', 'x-forwarded-for', 'x-real-ip', 'user-agent']) {
    const v = req.headers.get(h);
    if (v) headers[h] = v;
  }
  headers['x-mcp-client'] = '1';
  return { origin, headers, signal: req.signal };
}
