/**
 * The license server's public part, as plain fetch-style handlers: used by the
 * Next routes under app/api/license and by scripts/license-server.ts (the same
 * thing on its own, without Next, for a computer that only hands out keys).
 *
 *   POST /api/license/lease             activate / renew (lib/license/issuer.ts)
 *   GET  /api/license/releases          the newest desktop release (X-CT-Lease)
 *   GET  /api/license/releases/<name>   one of its files
 */
import { issueLease, issuerEnabled, leaseInGoodStanding } from './issuer';
import { latestRelease, releaseFile } from './releases';

const json = (body: unknown, status = 200) => Response.json(body, { status });

/** The caller: the first X-Forwarded-For hop (Caddy sets it to the real address), else X-Real-IP. */
function requestIp(h: Headers): string | null {
  return (h.get('x-forwarded-for') ?? h.get('x-real-ip') ?? '').split(',')[0].trim() || null;
}
const off = () => json({ error: 'This server does not issue license keys.' }, 404);

// Wrong keys from one address: a few a minute (a typo is fine, guessing is not).
const misses = new Map<string, number[]>();
const MISSES_PER_10_MIN = 10;

export async function leaseHandler(req: Request): Promise<Response> {
  if (!issuerEnabled()) return off();
  const ip = requestIp(req.headers) ?? 'unknown';
  const now = Date.now();
  const recent = (misses.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  if (recent.length >= MISSES_PER_10_MIN) return json({ error: 'Too many wrong keys. Wait 10 minutes.', code: 'rate_limited' }, 429);
  const body = await req.json().catch(() => ({}));
  const r = await issueLease({ key: body?.key, deviceId: body?.deviceId, deviceName: body?.deviceName, os: body?.os, version: body?.version, ip });
  if (!r.ok) {
    if (r.code === 'unknown') misses.set(ip, [...recent, now]);
    return json({ error: r.error, code: r.code }, 403);
  }
  return json({ lease: r.lease, label: r.label, expiresAt: r.expiresAt, serverTime: r.serverTime });
}

export async function releasesHandler(req: Request): Promise<Response> {
  if (!issuerEnabled()) return off();
  if (!(await leaseInGoodStanding(req.headers.get('x-ct-lease')))) return json({ error: 'No valid license.' }, 403);
  try {
    const r = await latestRelease();
    return json({ tag: r.tag, assets: r.assets.map((a) => ({ name: a.name, size: a.size })) });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
}

export async function releaseFileHandler(req: Request, name: string): Promise<Response> {
  if (!issuerEnabled()) return off();
  if (!(await leaseInGoodStanding(req.headers.get('x-ct-lease')))) return json({ error: 'No valid license.' }, 403);
  try {
    return (await releaseFile(name)) ?? json({ error: 'Not a file of the newest release.' }, 404);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
}
