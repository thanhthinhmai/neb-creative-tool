import { NextResponse } from 'next/server';
import {
  addClaudeSlot,
  claudeAccounts,
  claudeLoginSlot,
  claudeSignOut,
  claudeSlots,
  nextClaudeSlot,
  removeClaudeSlot,
  startClaudeLogin,
  submitClaudeCode,
} from '@/lib/claudeCode/auth';
import { checkClaudeUsage, claudeAtLimit, readClaudeUsage } from '@/lib/claudeCode/usage';
import { claudeId } from '@/lib/claudeCode/auth';
import { signinProxyName } from '@/lib/browser/signin';

export const dynamic = 'force-dynamic';

/**
 * Claude · plan: every Claude account of the app (never the tokens) and how
 * much of each plan's limits is used — from the last call, or asked now with
 * ?usage (every signed-in account, or only ?slot=N).
 *
 * The top-level signedIn / email / plan / usage describe the plan as a whole
 * (signed in when any account is), for callers that only ask that.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const only = Number(params.get('slot')) || null;
  const list = await claudeAccounts(params.has('fresh'));
  const accounts = await Promise.all(
    list.map(async (a) => {
      const usage = a.signedIn ? (params.has('usage') && (!only || only === a.slot) ? await checkClaudeUsage(a.slot) : await readClaudeUsage(a.slot)) : null;
      return { ...a, usage, atLimit: claudeAtLimit(usage) };
    }),
  );
  const first = accounts.find((a) => a.signedIn);
  const loginSlot = claudeLoginSlot();
  const nextSlot = nextClaudeSlot();
  return NextResponse.json({
    signedIn: Boolean(first),
    email: first?.email ?? null,
    plan: first?.plan ?? null,
    usage: first?.usage ?? null,
    login: loginSlot ? 'waiting' : 'idle',
    loginSlot,
    accounts,
    // The slot an added account gets, and the proxy its sign-in would go through.
    nextSlot,
    nextId: nextSlot ? claudeId(nextSlot) : null,
    nextProxy: nextSlot ? signinProxyName(claudeId(nextSlot)) : null,
  });
}

const slotOf = (v: unknown) => {
  const n = Number(v ?? 1);
  if (!claudeSlots().includes(n)) throw new Error('unknown Claude account');
  return n;
};

/**
 * { action: 'login', slot? } → { url, slot, opened, proxyName }; { action: 'add' } → a new
 * account's slot and its sign-in. opened: the link was opened here in a window through the slot's
 * proxy (the page must not open it again; the sign-in finishes by itself, or with the code); { action: 'code', code } finishes the
 * waiting sign-in; { action: 'logout', slot? }; { action: 'remove', slot }.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'login') return NextResponse.json(await startClaudeLogin(slotOf(body.slot)));
    if (body?.action === 'add') return NextResponse.json(await startClaudeLogin(addClaudeSlot()));
    if (body?.action === 'code' && typeof body.code === 'string') {
      submitClaudeCode(body.code);
      return NextResponse.json({ ok: true });
    }
    if (body?.action === 'logout') {
      await claudeSignOut(slotOf(body.slot));
      return NextResponse.json({ ok: true });
    }
    if (body?.action === 'remove') {
      await removeClaudeSlot(slotOf(body.slot));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
