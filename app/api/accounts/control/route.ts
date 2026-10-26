import { NextResponse } from 'next/server';
import { allHealth, clearAll, healthRow, setOff } from '@/lib/accounts/health';
import { parseAccount, type BrowserAccount } from '@/lib/browser/chrome';
import { accountLabel, accountService } from '@/lib/accounts/service';
import { API_KEY_PROVIDERS, keyRows, type ApiKeyProvider } from '@/lib/keys';
import { assignProxy, listProxies, maskProxy } from '@/lib/proxy/proxy';

/**
 * The controls every account shares on the Accounts page: its health (resting
 * until when and why, needs sign-in, off), "Use again", on/off, and its proxy.
 *
 *   GET                                   health of every account with a record, the proxies, who uses which
 *   POST { id, action: 'clear' }          back in line now (rests, strikes, sign-in flag cleared)
 *   POST { id, action: 'off' | 'on' }     turn the account off / on
 *   POST { id, action: 'proxy', proxyId } give it a proxy (null: none). A browser account's Chrome is
 *                                         closed so it reopens through the new proxy. Refused when another
 *                                         account of the same kind already uses that proxy.
 */

/** The provider and name of every API key, by account id: their ids are only fingerprints. */
function keyInfo(): Map<string, { provider: string; label: string }> {
  const out = new Map<string, { provider: string; label: string }>();
  for (const provider of Object.keys(API_KEY_PROVIDERS) as ApiKeyProvider[]) {
    for (const r of keyRows(provider)) out.set(r.accountId, { provider, label: `${API_KEY_PROVIDERS[provider].name} key ${r.label ?? `••••${r.last4}`}` });
  }
  return out;
}

/** Kind and name of each account that has a proxy: the page greys a proxy out for the other accounts of that kind. */
function users(assign: Record<string, string>) {
  const keys = keyInfo();
  return Object.fromEntries(
    Object.keys(assign).map((id) => [id, { service: accountService(id, keys.get(id)?.provider), label: accountLabel(id, keys.get(id)?.label) }]),
  );
}

function state() {
  const { proxies, assign } = listProxies();
  const ids = new Set([...Object.keys(allHealth()), ...Object.keys(assign)]);
  return {
    health: Object.fromEntries([...ids].map((id) => [id, healthRow(id)])),
    proxies: proxies.map((p) => ({ id: p.id, name: p.name, address: maskProxy(p.url), check: p.check ?? null })),
    assign,
    users: users(assign),
  };
}

export async function GET() {
  return NextResponse.json(state());
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const id = typeof body?.id === 'string' ? body.id : '';
  if (!/^(key|codex|claude|browser):[\w.-]+$/.test(id)) return NextResponse.json({ error: 'unknown account' }, { status: 400 });
  let note: string | null = null;
  try {
    if (body.action === 'clear') clearAll(id);
    else if (body.action === 'off' || body.action === 'on') setOff(id, body.action === 'off');
    else if (body.action === 'proxy') {
      const proxyId = typeof body.proxyId === 'string' ? body.proxyId : null;
      if (proxyId) {
        // One proxy per account of a kind: two ChatGPT accounts on one proxy show OpenAI one IP.
        const { proxies, assign } = listProxies();
        const keys = keyInfo();
        const kind = accountService(id, keys.get(id)?.provider);
        const taken = Object.entries(assign).find(
          ([other, pid]) => pid === proxyId && other !== id && accountService(other, keys.get(other)?.provider) === kind,
        );
        if (taken) {
          const name = proxies.find((p) => p.id === proxyId)?.name ?? 'This proxy';
          throw new Error(
            `${name} is already used by ${accountLabel(taken[0], keys.get(taken[0])?.label)}. Two accounts of the same kind must not share a proxy — pick another one.`,
          );
        }
      }
      assignProxy(id, proxyId);
      if (id.startsWith('browser:')) {
        const account = id.slice('browser:'.length);
        if (parseAccount(account)) {
          const { closeChrome } = await import('@/lib/browser/status');
          const { busyHere, chromeIsUp } = await import('@/lib/browser/chrome');
          if (await chromeIsUp(account as BrowserAccount)) {
            if (busyHere(account as BrowserAccount)) note = 'A job is using this browser: it reopens through the new proxy after the job.';
            else {
              await closeChrome(account as BrowserAccount);
              note = 'Its browser was closed; it reopens through the new proxy.';
            }
          }
        }
      }
    } else return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  return NextResponse.json({ ...state(), note });
}
