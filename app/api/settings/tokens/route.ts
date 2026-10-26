import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { createApiToken, EXPIRY_DAYS, listApiTokens, MAX_TOKENS, revokeApiToken, tokenRequests, updateApiToken } from '@/lib/auth/tokens';
import { parseRules } from '@/lib/auth/tokenPolicy';
import { isUuid, notFound } from '@/lib/api/guard';

/**
 * API tokens for scripts and agents (Settings › API tokens). Owner only, and
 * only from a signed-in browser: a token can never list, make or change tokens.
 *   GET                                   the tokens with today's counts (never the token itself)
 *   GET    ?id=…&log=1                    that token's last requests
 *   POST   { name, role, days, ...rules } make one; the answer carries the token, shown once
 *   PATCH  { id, name?, ...rules }        change its name or rules (next request on)
 *   DELETE ?id=                           revoke one (stops working at once)
 * Rules: canSpend, dailyPaidLimit, alertPaidAt, rateLimit, allowIps (lib/auth/tokenPolicy.ts).
 */

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const q = new URL(req.url).searchParams;
  const id = q.get('id');
  if (id !== null) {
    if (!isUuid(id) || !(await listApiTokens()).some((t) => t.id === id)) return notFound('No such token.');
    return NextResponse.json({ requests: await tokenRequests(id, Number(q.get('limit') ?? 100) || 100) });
  }
  return NextResponse.json({ tokens: await listApiTokens() });
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 60) : '';
  if (!name) return bad('Give the token a name, e.g. the agent that will use it.');
  const role = body?.role === 'owner' ? 'owner' : body?.role === 'member' ? 'member' : null;
  if (!role) return bad('Pick what the token can do: member or owner.');
  const days = body?.days == null ? null : Number(body.days);
  if (days !== null && !EXPIRY_DAYS.includes(days as (typeof EXPIRY_DAYS)[number])) return bad(`Ends after ${EXPIRY_DAYS.join(', ')} days, or never (null).`);
  const parsed = parseRules(body ?? {}, false);
  if ('error' in parsed) return bad(parsed.error);
  if ((await listApiTokens()).length >= MAX_TOKENS) return bad(`At most ${MAX_TOKENS} tokens — revoke one you no longer use.`, 409);
  const { token, id } = await createApiToken({ userId: auth.user.id, name, role, days, ...parsed.rules });
  return NextResponse.json({ token, id, tokens: await listApiTokens() });
}

export async function PATCH(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  if (!isUuid(body?.id)) return notFound('No such token.');
  const parsed = parseRules(body, true);
  if ('error' in parsed) return bad(parsed.error);
  const change: Parameters<typeof updateApiToken>[1] = { ...parsed.rules };
  if ('name' in body) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
    if (!name) return bad('A token needs a name.');
    change.name = name;
  }
  if (!Object.keys(change).length) return bad('Nothing to change.');
  if (!(await updateApiToken(body.id, change))) return notFound('No such token.');
  return NextResponse.json({ ok: true, tokens: await listApiTokens() });
}

export async function DELETE(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const id = new URL(req.url).searchParams.get('id');
  if (!isUuid(id) || !(await revokeApiToken(id))) return notFound('No such token.');
  return NextResponse.json({ ok: true, tokens: await listApiTokens() });
}
