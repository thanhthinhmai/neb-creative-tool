import { NextResponse } from 'next/server';
import { accountLabel, accountService } from '@/lib/accounts/service';
import { accountsOf } from '@/lib/browser/known';
import { claudeAccounts } from '@/lib/claudeCode/auth';
import { codexAccounts } from '@/lib/codex/usage';
import { API_KEY_PROVIDERS, keyRows, type ApiKeyProvider } from '@/lib/keys';
import { listProxies } from '@/lib/proxy/proxy';

/**
 * "Give every account its own proxy" (Accounts page): a plan, account →
 * proxy, for every account that has none. Nothing is changed here — the page
 * applies the plan one account at a time through POST /api/accounts/control,
 * which enforces one proxy per account of a kind and reopens browser windows.
 *
 *   GET            the plan for browser accounts, ChatGPT · direct and Claude · plan
 *   GET ?keys=1    API keys too
 *
 * Only proxies whose last check worked and that do not show this computer's
 * own IP are used; for each account, an exit IP no account of its kind is on
 * (two proxies with one exit IP count as one), preferring IPs no account uses
 * at all, then the least used.
 */

interface Account {
  id: string;
  label: string;
  kind: string;
}

async function accounts(withKeys: boolean): Promise<Account[]> {
  const out: Account[] = [];
  for (const service of ['flow', 'chatgpt', 'meta', 'grok'] as const) {
    for (const a of await accountsOf(service)) {
      const id = `browser:${a}`;
      out.push({ id, label: accountLabel(id), kind: accountService(id) });
    }
  }
  for (const a of await codexAccounts().catch(() => [])) {
    const id = `codex:${a.slot}`;
    out.push({ id, label: `${accountLabel(id)}${a.email ? ` (${a.email})` : ''}`, kind: accountService(id) });
  }
  for (const a of await claudeAccounts().catch(() => [])) {
    if (!a.signedIn) continue;
    const id = `claude:${a.slot}`;
    out.push({ id, label: `${accountLabel(id)}${a.email ? ` (${a.email})` : ''}`, kind: accountService(id) });
  }
  if (withKeys) {
    for (const provider of Object.keys(API_KEY_PROVIDERS) as ApiKeyProvider[]) {
      for (const r of keyRows(provider)) {
        out.push({
          id: r.accountId,
          label: `${API_KEY_PROVIDERS[provider].name} key ${r.label ?? `••••${r.last4}`}`,
          kind: accountService(r.accountId, provider),
        });
      }
    }
  }
  return out;
}

export async function GET(req: Request) {
  const withKeys = new URL(req.url).searchParams.get('keys') === '1';
  const { proxies, assign } = listProxies();
  const all = await accounts(withKeys);
  const kindOf = new Map(all.map((a) => [a.id, a.kind]));
  // Proxies that exit at one IP are one IP to the provider: kinds and load are counted per exit IP.
  const ipOf = new Map(proxies.map((p) => [p.id, p.check?.ip ?? `proxy:${p.id}`]));
  const users = new Map<string, Set<string>>(); // exit IP → kinds on it
  const load = new Map<string, number>(); // exit IP → accounts on it
  for (const [acc, pid] of Object.entries(assign)) {
    const ip = ipOf.get(pid) ?? `proxy:${pid}`;
    users.set(ip, (users.get(ip) ?? new Set()).add(kindOf.get(acc) ?? accountService(acc)));
    load.set(ip, (load.get(ip) ?? 0) + 1);
  }
  // Working, and not showing this computer's own IP (such a proxy hides nothing).
  const working = proxies.filter((p) => p.check?.ok && !p.sameAsOwn);
  const plan: { account: string; label: string; proxyId: string; proxyName: string; ip: string | null }[] = [];
  const left: { account: string; label: string }[] = [];
  for (const a of all) {
    if (assign[a.id]) continue;
    const free = working
      .filter((p) => !users.get(ipOf.get(p.id)!)?.has(a.kind))
      .sort((x, y) => (load.get(ipOf.get(x.id)!) ?? 0) - (load.get(ipOf.get(y.id)!) ?? 0));
    const pick = free[0];
    if (!pick) {
      left.push({ account: a.id, label: a.label });
      continue;
    }
    plan.push({ account: a.id, label: a.label, proxyId: pick.id, proxyName: pick.name, ip: pick.check?.ip ?? null });
    const ip = ipOf.get(pick.id)!;
    users.set(ip, (users.get(ip) ?? new Set()).add(a.kind));
    load.set(ip, (load.get(ip) ?? 0) + 1);
  }
  return NextResponse.json({
    plan,
    left,
    alreadySet: all.filter((a) => assign[a.id]).length,
    workingProxies: working.length,
    notWorking: proxies.filter((p) => !p.check?.ok).length,
    sameAsOwn: proxies.filter((p) => p.check?.ok && p.sameAsOwn).length,
  });
}
