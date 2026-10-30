import { NextResponse } from 'next/server';
import { addKey, API_KEY_PROVIDERS, cleanBaseUrl, editKey, keyRows, removeKey, testKey, wakeKey, type ApiKeyProvider } from '@/lib/keys';

/**
 * The API-key accounts (Accounts page). A provider can have several keys; they
 * never come back in full — only their last 4 characters and where each comes
 * from (added here / .env.local).
 *
 *   GET                                       every provider and its keys
 *   POST   { provider, key, label?, baseUrl? } test the key (on its own server when it has one), then add it
 *   POST   { provider, bulk, baseUrl? }       several, one per line ("label | key" or the key alone), each tested and
 *                                             added; a result per line with the key's last 4 characters only
 *   PATCH  { provider, id, first?, label?, wake? }  try it first / rename / take it out of its rest
 *   DELETE { provider, id }                   remove an added key
 */

const isProvider = (p: unknown): p is ApiKeyProvider => typeof p === 'string' && p in API_KEY_PROVIDERS;

function list() {
  return (Object.keys(API_KEY_PROVIDERS) as ApiKeyProvider[]).map((id) => {
    const p = API_KEY_PROVIDERS[id];
    const { env, name, use, placeholder, link } = p;
    return { id, env, name, use, placeholder, link, baseUrl: 'baseUrl' in p && p.baseUrl, keys: keyRows(id) };
  });
}

const fail = (err: unknown, status = 400) => NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status });

export async function GET() {
  return NextResponse.json({ providers: list() });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  if (!isProvider(body?.provider)) return fail('unknown provider');
  let baseUrl: string | null;
  try {
    baseUrl = 'baseUrl' in API_KEY_PROVIDERS[body.provider as ApiKeyProvider] ? cleanBaseUrl(body.baseUrl) : null;
  } catch (err) {
    return fail(err);
  }
  if (typeof body?.bulk === 'string') {
    try {
      return NextResponse.json({ results: await addMany(body.provider, body.bulk, baseUrl), providers: list() });
    } catch (err) {
      return fail(err);
    }
  }
  if (key.length < 8 || /\s/.test(key)) return fail('That does not look like a key.');
  const check = await testKey(body.provider, key, baseUrl);
  if (check.ok === false) return fail(check.detail);
  try {
    addKey(body.provider, key, typeof body.label === 'string' ? body.label : null, baseUrl);
  } catch (err) {
    return fail(err);
  }
  return NextResponse.json({ check, providers: list() });
}

export async function PATCH(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (!isProvider(body?.provider) || typeof body?.id !== 'string') return fail('unknown key');
  try {
    if (body.wake) wakeKey(body.provider, body.id);
    if (body.first || body.label !== undefined) editKey(body.provider, body.id, { first: Boolean(body.first), label: body.label });
  } catch (err) {
    return fail(err);
  }
  return NextResponse.json({ providers: list() });
}

export async function DELETE(req: Request) {
  const body = await req.json().catch(() => ({}));
  if (!isProvider(body?.provider) || typeof body?.id !== 'string') return fail('unknown key');
  removeKey(body.provider, body.id);
  return NextResponse.json({ providers: list() });
}

interface BulkKey {
  line: number;
  label: string | null;
  /** The key's last 4 characters — never more. */
  last4: string | null;
  status: 'added' | 'duplicate' | 'refused' | 'bad';
  detail: string;
}

async function addMany(provider: ApiKeyProvider, text: string, baseUrl: string | null): Promise<BulkKey[]> {
  const lines = text
    .split(/\r?\n/)
    .map((raw, i) => ({ raw: raw.trim(), line: i + 1 }))
    .filter((l) => l.raw);
  if (lines.length > 50) throw new Error('At most 50 keys at once.');
  const out: BulkKey[] = [];
  for (const { raw, line } of lines) {
    const bar = raw.indexOf('|');
    const label = bar >= 0 ? raw.slice(0, bar).trim() || null : null;
    const key = (bar >= 0 ? raw.slice(bar + 1) : raw).trim();
    const last4 = key.length >= 8 ? key.slice(-4) : null;
    if (key.length < 8 || /\s/.test(key)) {
      out.push({ line, label, last4: null, status: 'bad', detail: 'not a key' });
      continue;
    }
    const check = await testKey(provider, key, baseUrl);
    if (check.ok === false) {
      out.push({ line, label, last4, status: 'refused', detail: check.detail });
      continue;
    }
    try {
      addKey(provider, key, label, baseUrl);
      out.push({ line, label, last4, status: 'added', detail: check.detail });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      out.push({ line, label, last4, status: /already/i.test(msg) ? 'duplicate' : 'bad', detail: msg });
    }
  }
  return out;
}
