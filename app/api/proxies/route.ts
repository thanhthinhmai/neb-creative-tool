import { NextResponse } from 'next/server';
import { ackIpChange, addProxy, editProxy, listProxies, maskProxy, normaliseProxy, ownIp, removeProxy, testProxy, watchAssigned } from '@/lib/proxy/proxy';

/**
 * The proxies accounts can go out through (Accounts page). Passwords never
 * come back: only scheme, user, host and port.
 *
 *   GET                              the proxies (with their IP history and any IP change), who uses each,
 *                                    and this computer's own IP; proxies in use that are due are checked
 *                                    again in the background
 *   POST   { url, name? }            add one, then test it
 *   POST   { action: 'test', id }    test one: the IP the world sees through it
 *   POST   { action: 'bulk', text }  add many, one per line ("name | proxy", "proxy # name" or just the proxy), each tested;
 *                                    answers a result per line and pasted proxies that exit at the same IP
 *   PATCH  { id, name?, url? }       rename / change address (tested again)
 *   PATCH  { id, ack: true }         "OK, keep it": the IP change was seen
 *   DELETE { id }                    remove; its accounts go back to no proxy
 */

function list() {
  const { proxies, assign } = listProxies();
  return proxies.map((p) => ({
    id: p.id,
    name: p.name,
    address: maskProxy(p.url),
    check: p.check ?? null,
    history: p.history ?? [],
    ipChange: p.ipChange ?? null,
    sameAsOwn: Boolean(p.sameAsOwn),
    accounts: Object.entries(assign)
      .filter(([, pid]) => pid === p.id)
      .map(([acc]) => acc),
  }));
}

const fail = (err: unknown) => NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });

export async function GET(req: Request) {
  watchAssigned();
  const own = new URL(req.url).searchParams.has('ip') ? await ownIp() : null;
  return NextResponse.json({ proxies: list(), ownIp: own });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'bulk') return NextResponse.json({ ...(await bulkAdd(String(body.text ?? ''))), proxies: list() });
    if (body?.action === 'test') {
      const check = await testProxy(String(body.id));
      return NextResponse.json({ check, proxies: list() });
    }
    const entry = addProxy(String(body?.url ?? ''), typeof body?.name === 'string' ? body.name : null);
    const check = await testProxy(entry.id);
    return NextResponse.json({ id: entry.id, check, proxies: list() });
  } catch (err) {
    return fail(err);
  }
}

export async function PATCH(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.ack) {
      ackIpChange(String(body.id));
      return NextResponse.json({ proxies: list() });
    }
    editProxy(String(body?.id), { name: body?.name, url: body?.url });
    const check = body?.url ? await testProxy(String(body.id)) : null;
    return NextResponse.json({ check, proxies: list() });
  } catch (err) {
    return fail(err);
  }
}

export async function DELETE(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    const freed = removeProxy(String(body?.id));
    return NextResponse.json({ freed, proxies: list() });
  } catch (err) {
    return fail(err);
  }
}

interface BulkLine {
  line: number;
  name: string | null;
  /** host:port and scheme, never the password. */
  address: string | null;
  status: 'added' | 'duplicate' | 'bad' | 'not-working';
  ip: string | null;
  error: string | null;
}

/** "name | proxy", "proxy # name" or the proxy alone. */
function splitLine(raw: string): { name: string | null; proxy: string } {
  const bar = raw.indexOf('|');
  if (bar >= 0) return { name: raw.slice(0, bar).trim() || null, proxy: raw.slice(bar + 1).trim() };
  const hash = raw.lastIndexOf(' #');
  if (hash >= 0) return { name: raw.slice(hash + 2).trim() || null, proxy: raw.slice(0, hash).trim() };
  return { name: null, proxy: raw.trim() };
}

async function bulkAdd(text: string): Promise<{ results: BulkLine[]; sameIp: { ip: string; lines: number[] }[] }> {
  const lines = text
    .split(/\r?\n/)
    .map((raw, i) => ({ raw: raw.trim(), line: i + 1 }))
    .filter((l) => l.raw && !l.raw.startsWith('//'));
  if (lines.length > 100) throw new Error('At most 100 proxies at once.');
  const results: BulkLine[] = [];
  const added: { r: BulkLine; id: string }[] = [];
  for (const { raw, line } of lines) {
    const { name, proxy } = splitLine(raw);
    let address: string | null = null;
    try {
      address = maskProxy(normaliseProxy(proxy));
    } catch (err) {
      results.push({ line, name, address: null, status: 'bad', ip: null, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    try {
      const entry = addProxy(proxy, name);
      const r: BulkLine = { line, name: entry.name, address, status: 'added', ip: null, error: null };
      results.push(r);
      added.push({ r, id: entry.id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ line, name, address, status: /already/i.test(msg) ? 'duplicate' : 'bad', ip: null, error: msg });
    }
  }
  // Test the new ones, a few at a time.
  for (let i = 0; i < added.length; i += 4) {
    await Promise.all(
      added.slice(i, i + 4).map(async ({ r, id }) => {
        const check = await testProxy(id).catch((err) => ({ ok: false, ip: null, error: err instanceof Error ? err.message : String(err) }));
        r.ip = check.ip;
        if (!check.ok) {
          r.status = 'not-working';
          r.error = check.error;
        }
      }),
    );
  }
  const byIp = new Map<string, number[]>();
  for (const r of results) if (r.ip) byIp.set(r.ip, [...(byIp.get(r.ip) ?? []), r.line]);
  return { results, sameIp: [...byIp].filter(([, l]) => l.length > 1).map(([ip, l]) => ({ ip, lines: l })) };
}
