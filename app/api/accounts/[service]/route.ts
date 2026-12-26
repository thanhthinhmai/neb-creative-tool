import { NextResponse } from 'next/server';
import { parseAccount, type BrowserAccount } from '@/lib/browser/chrome';
import { addAccount, removeAccount } from '@/lib/browser/known';
import { forget } from '@/lib/accounts/health';
import { assignProxy } from '@/lib/proxy/proxy';
import { accountStatus, closeChrome, connectAccount, disconnectAccount, showAccount } from '@/lib/browser/status';

/**
 * Actions on one account (body: { action }):
 *   connect     open its Chrome on the sign-in page, in front, to sign in by hand
 *   show        bring its Chrome window on the screen as it is (a check or notice to answer there)
 *   check       re-read whether it is signed in
 *   close       close its Chrome (the login is kept)
 *   disconnect  sign out: clear its cookies
 *   add         another account of this service ("flow" → "flow-2"…), opened to sign in
 *   remove      take the account off the list (its profile stays on disk; the first one is marked removed)
 * Each answers with the account's status afterwards (add: the new account's).
 */
export async function POST(req: Request, ctx: { params: Promise<{ service: string }> }) {
  const { service } = await ctx.params;
  const parsed = parseAccount(service);
  if (!parsed) return NextResponse.json({ error: 'unknown account' }, { status: 404 });
  let s = service as BrowserAccount;
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'add') {
      s = await addAccount(parsed.service);
      await connectAccount(s);
    } else if (body?.action === 'remove') {
      await removeAccount(s);
      // Its health record and proxy go with it.
      forget(`browser:${s}`);
      assignProxy(`browser:${s}`, null);
      return NextResponse.json({ removed: s });
    } else if (body?.action === 'connect') await connectAccount(s);
    else if (body?.action === 'show') await showAccount(s);
    else if (body?.action === 'close') await closeChrome(s);
    else if (body?.action === 'disconnect') await disconnectAccount(s);
    else if (body?.action !== 'check') return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
  // After close, give Chrome a moment to let go of its port.
  if (body?.action === 'close') await new Promise((r) => setTimeout(r, 800));
  return NextResponse.json({ account: await accountStatus(s) });
}
