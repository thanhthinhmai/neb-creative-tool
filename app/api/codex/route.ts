import { NextResponse } from 'next/server';
import { codexId, codexSignOut, codexStatus, MAX_CODEX_ACCOUNTS, nextCodexSlot, startCodexLogin } from '@/lib/codex/auth';
import { signinProxyName } from '@/lib/browser/signin';
import { codexAccounts } from '@/lib/codex/usage';

export const dynamic = 'force-dynamic';

/**
 * ChatGPT · direct: whether it is signed in (never the tokens), every signed-in
 * account with its Codex limits (?usage reads them now), and the first one's
 * usage as `usage` (kept for older callers).
 */
export async function GET(req: Request) {
  const status = await codexStatus();
  const accounts = status.signedIn ? await codexAccounts(new URL(req.url).searchParams.has('usage')) : [];
  // The slot an added account signs in to, and the proxy that sign-in would go through.
  const nextSlot = await nextCodexSlot();
  return NextResponse.json({
    ...status,
    usage: accounts[0]?.usage ?? null,
    accounts,
    max: MAX_CODEX_ACCOUNTS,
    nextSlot,
    nextId: nextSlot ? codexId(nextSlot) : null,
    nextProxy: nextSlot ? signinProxyName(codexId(nextSlot)) : null,
  });
}

/**
 * { action: 'login', slot? } → { url, slot, opened, proxyName }: the URL to sign in at (no slot: the next
 *   free one, i.e. add an account). opened: it was opened here in a window through the slot's proxy —
 *   the page must not open it again;
 * { action: 'logout', slot? } forgets that account's tokens (slot 1 by default).
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const slot = Number.isInteger(body?.slot) && body.slot >= 1 && body.slot <= MAX_CODEX_ACCOUNTS ? (body.slot as number) : undefined;
  try {
    if (body?.action === 'login') return NextResponse.json(await startCodexLogin(slot));
    if (body?.action === 'logout') {
      await codexSignOut(slot ?? 1);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
