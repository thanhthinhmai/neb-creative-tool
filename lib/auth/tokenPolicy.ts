import { isIP } from 'node:net';
import { and, eq, lt } from 'drizzle-orm';
import { db } from '../db';
import { apiIdempotency, apiTokenRequests } from '../db/schema';
import { paidOperation } from '../api/paid';
import { paidCallsToday, type TokenPolicy, type TokenRules } from './tokens';

/**
 * What proxy.ts checks on every request made with an API token, in order:
 *   address    the token's allowed IPs / ranges              → 403
 *   speed      requests per minute (sliding minute)          → 429 + Retry-After
 *   spending   paid operations need "can spend"              → 403
 *   daily cap  paid calls let through today                  → 429
 * A paid call repeated with a finished Idempotency-Key is let through as a
 * replay (lib/api/idempotency.ts answers it) and not counted.
 * Every request is written to api_token_requests with what happened, and a
 * notice goes out (Telegram / webhook, Settings › Notifications) the first
 * time a day a token passes its alert level or hits its cap.
 */

export type Outcome = 'allowed' | 'replay' | 'no-spend' | 'daily-limit' | 'rate-limit' | 'ip';

/** A paid call repeated with an Idempotency-Key that already has its answer: the route replays it, nothing is spent. */
async function isReplay(tokenId: string, key: string | null): Promise<boolean> {
  if (!key) return false;
  const [row] = await db
    .select({ state: apiIdempotency.state })
    .from(apiIdempotency)
    .where(and(eq(apiIdempotency.owner, `token:${tokenId}`), eq(apiIdempotency.key, key.trim())))
    .catch(() => []);
  return row?.state === 'done';
}

// ── Rules sent from Settings ─────────────────────────────────────────────

export const RATE_LIMITS = [10, 30, 60, 120, 300] as const;

/** Check and normalise rules from a request body; an error message for the user, or the rules. */
export function parseRules(body: Record<string, unknown>, partial: boolean): { error: string } | { rules: Partial<TokenRules> } {
  const rules: Partial<TokenRules> = {};
  const has = (k: string) => k in body;
  const intOrNull = (v: unknown, max: number) => {
    if (v === null || v === '' || v === undefined) return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : NaN;
  };
  if (!partial || has('canSpend')) {
    if (typeof (body.canSpend ?? false) !== 'boolean') return { error: 'canSpend is true or false.' };
    rules.canSpend = Boolean(body.canSpend);
  }
  if (!partial || has('dailyPaidLimit')) {
    const n = intOrNull(body.dailyPaidLimit, 10_000);
    if (Number.isNaN(n)) return { error: 'Paid calls a day: a whole number from 1 to 10000, or empty for no limit.' };
    rules.dailyPaidLimit = n;
  }
  if (!partial || has('alertPaidAt')) {
    const n = intOrNull(body.alertPaidAt, 10_000);
    if (Number.isNaN(n)) return { error: 'Alert after: a whole number from 1 to 10000, or empty for none.' };
    rules.alertPaidAt = n;
  }
  if (!partial || has('rateLimit')) {
    const n = body.rateLimit == null ? 60 : Number(body.rateLimit);
    if (!RATE_LIMITS.includes(n as (typeof RATE_LIMITS)[number])) return { error: `Requests a minute: one of ${RATE_LIMITS.join(', ')}.` };
    rules.rateLimit = n;
  }
  if (!partial || has('allowIps')) {
    const raw = Array.isArray(body.allowIps) ? body.allowIps : typeof body.allowIps === 'string' ? body.allowIps.split(/[\s,]+/) : [];
    const list = [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))];
    if (list.length > 20) return { error: 'At most 20 addresses.' };
    const bad = list.find((x) => !parseRange(x));
    if (bad) return { error: `“${bad}” is not an IP address or range (e.g. 203.0.113.7 or 203.0.113.0/24).` };
    rules.allowIps = list;
  }
  return { rules };
}

// ── Addresses ────────────────────────────────────────────────────────────

/** "::ffff:1.2.3.4" → "1.2.3.4"; "[::1]:3000" style is not expected here. */
function plain(ip: string): string {
  const v = ip.trim().toLowerCase();
  return v.startsWith('::ffff:') && isIP(v.slice(7)) === 4 ? v.slice(7) : v;
}

function v4(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  return ip.split('.').reduce((a, p) => (a << 8) + Number(p), 0) >>> 0;
}

/** An IPv4 / IPv6 address or an IPv4 CIDR range. */
function parseRange(s: string): { ip: string; bits: number | null } | null {
  const [ip, bits] = s.split('/');
  const p = plain(ip ?? '');
  const kind = isIP(p);
  if (!kind) return null;
  if (bits === undefined) return { ip: p, bits: null };
  const n = Number(bits);
  if (kind !== 4 || !Number.isInteger(n) || n < 0 || n > 32) return null;
  return { ip: p, bits: n };
}

export function ipAllowed(ip: string | null, allow: string[]): boolean {
  if (!allow.length) return true;
  if (!ip) return false;
  const me = plain(ip);
  return allow.some((entry) => {
    const r = parseRange(entry);
    if (!r) return false;
    if (r.bits === null) return r.ip === me;
    const a = v4(me);
    const b = v4(r.ip);
    if (a === null || b === null) return false;
    const mask = r.bits === 0 ? 0 : (~0 << (32 - r.bits)) >>> 0;
    return (a & mask) === (b & mask);
  });
}

/**
 * The caller's address: the first X-Forwarded-For hop. Next only fills that header
 * when it is missing (base-server: `??= socket.remoteAddress`), so reached directly a
 * caller can send its own; it is trustworthy only behind a reverse proxy that
 * overwrites it (nginx `proxy_set_header X-Forwarded-For $remote_addr;`).
 */
export function requestIp(headers: Headers): string | null {
  const h = headers.get('x-forwarded-for') ?? headers.get('x-real-ip') ?? '';
  return h.split(',')[0]?.trim() || null;
}

// ── Speed ────────────────────────────────────────────────────────────────

const hits = new Map<string, number[]>();

/** Seconds to wait when this token is over its per-minute rate, else 0 (the request is counted). */
function overRate(tokenId: string, perMinute: number): number {
  const now = Date.now();
  const recent = (hits.get(tokenId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= perMinute) {
    hits.set(tokenId, recent);
    return Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000));
  }
  recent.push(now);
  hits.set(tokenId, recent);
  if (hits.size > 1000) for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k);
  return 0;
}

// ── Log + notices ────────────────────────────────────────────────────────

let lastPrune = 0;

async function log(tokenId: string, method: string, path: string, paid: string | null, outcome: Outcome, ip: string | null) {
  await db
    .insert(apiTokenRequests)
    .values({ tokenId, method, path: path.slice(0, 300), paid, outcome, ip })
    .catch(() => {});
  if (Date.now() - lastPrune > 3_600_000) {
    lastPrune = Date.now();
    await db
      .delete(apiTokenRequests)
      .where(lt(apiTokenRequests.at, new Date(Date.now() - 30 * 86_400_000)))
      .catch(() => {});
  }
}

/** Telegram / webhook (Settings › Notifications), once per token, level and day. Never throws. */
async function notice(token: TokenPolicy, what: 'alert' | 'cap', n: number) {
  try {
    const { notifyEvent } = await import('../notify');
    const day = new Date().toISOString().slice(0, 10);
    await notifyEvent({
      at: Date.now(),
      account: `token:${token.id}:${what}:${day}`,
      kind: 'api-token',
      text:
        what === 'cap'
          ? `API token “${token.name}” reached its limit of ${n} paid calls today; further paid calls are refused until midnight.`
          : `API token “${token.name}” has made ${n} paid calls today (alert level ${token.alertPaidAt}).`,
    });
  } catch {
    /* a notice never blocks a request */
  }
}

// ── The check ────────────────────────────────────────────────────────────

export interface Verdict {
  ok: boolean;
  status?: number;
  error?: string;
  headers?: Record<string, string>;
}

/** Decide one token request and write it to the log. */
export async function checkTokenRequest(token: TokenPolicy, method: string, path: string, headers: Headers): Promise<Verdict> {
  const ip = requestIp(headers);
  const paid = paidOperation(method, path);
  const stop = async (outcome: Outcome, v: Verdict): Promise<Verdict> => {
    await log(token.id, method, path, paid, outcome, ip);
    return v;
  };

  if (!ipAllowed(ip, token.allowIps)) {
    return stop('ip', { ok: false, status: 403, error: `This API token cannot be used from ${ip ?? 'an unknown address'}.` });
  }
  const wait = overRate(token.id, token.rateLimit);
  if (wait) {
    return stop('rate-limit', {
      ok: false,
      status: 429,
      error: `Too many requests: this token allows ${token.rateLimit} a minute. Try again in ${wait}s.`,
      headers: { 'retry-after': String(wait), 'x-ratelimit-limit': String(token.rateLimit), 'x-ratelimit-remaining': '0' },
    });
  }
  if (paid && (await isReplay(token.id, headers.get('idempotency-key')))) {
    await log(token.id, method, path, paid, 'replay', ip);
    return { ok: true };
  }
  if (paid) {
    if (!token.canSpend) {
      return stop('no-spend', {
        ok: false,
        status: 403,
        error: 'This API token may not spend money or credits. Ask the owner to allow spending for it (Settings › API tokens).',
      });
    }
    const done = await paidCallsToday(token.id);
    if (token.dailyPaidLimit !== null && done >= token.dailyPaidLimit) {
      void notice(token, 'cap', token.dailyPaidLimit);
      return stop('daily-limit', {
        ok: false,
        status: 429,
        error: `This API token reached its limit of ${token.dailyPaidLimit} paid calls today. It resets at midnight.`,
      });
    }
    if (token.alertPaidAt !== null && done + 1 >= token.alertPaidAt) void notice(token, 'alert', done + 1);
  }
  await log(token.id, method, path, paid, 'allowed', ip);
  return { ok: true };
}
