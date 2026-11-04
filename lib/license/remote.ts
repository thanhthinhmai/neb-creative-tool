/**
 * Keys kept on another server (the license VPS, deploy/license): with
 * LICENSE_ADMIN_URL and LICENSE_ADMIN_TOKEN set, Settings › Licenses works on
 * that server's keys through its /admin routes (scripts/license-server.ts)
 * instead of this install's database. The owner check stays here; the token
 * never reaches the browser.
 */
import { issuerEnabled } from './issuer';

export function remoteAdmin(): { url: string; token: string } | null {
  const url = process.env.LICENSE_ADMIN_URL?.trim().replace(/\/+$/, '');
  const token = process.env.LICENSE_ADMIN_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

/** Settings › Licenses has keys to show: kept here, or on the license server. */
export const licensesAvailable = () => Boolean(remoteAdmin()) || issuerEnabled();

/** The same call on the license server; its answer as it came (an unreachable server: 502). */
export async function forwardAdmin(method: string, path: string, body?: unknown): Promise<Response> {
  const r = remoteAdmin()!;
  try {
    const res = await fetch(`${r.url}/admin${path}`, {
      method,
      headers: { authorization: `Bearer ${r.token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const j = await res.json().catch(() => ({ error: `The license server answered ${res.status}.` }));
    return Response.json(j, { status: res.status });
  } catch (e) {
    return Response.json({ error: `The license server (${r.url}) does not answer: ${e instanceof Error ? e.message : e}` }, { status: 502 });
  }
}
