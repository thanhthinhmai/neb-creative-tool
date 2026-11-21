'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Skeleton } from '@/components/ui';
import { useAccountControls } from './AccountControls';

/**
 * One line over the Account page: how many accounts there are and how many
 * can work now, rest, need signing in or are off — counted over every kind
 * (browser accounts, ChatGPT · direct, Claude · plan, API keys).
 */
export function AccountsSummary() {
  const { health, proxies } = useAccountControls();
  const [ids, setIds] = useState<string[] | null>(null);
  // Browser accounts with no sign-in at all (never connected here): not ready, whatever their health says.
  const [unsigned, setUnsigned] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    const get = (u: string) =>
      fetch(u, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
    void Promise.all([get('/api/accounts'), get('/api/codex'), get('/api/claude-plan'), get('/api/keys')]).then(([b, c, cl, k]) => {
      if (!alive) return;
      const out: string[] = [];
      const none = new Set<string>();
      for (const a of (b?.accounts ?? []) as { service: string; signedIn?: boolean; remembered?: boolean | null }[]) {
        out.push(`browser:${a.service}`);
        if (!a.signedIn && !a.remembered) none.add(`browser:${a.service}`);
      }
      setUnsigned(none);
      for (const a of (c?.accounts ?? []) as { slot: number }[]) out.push(`codex:${a.slot}`);
      for (const a of (cl?.accounts ?? []) as { slot: number; signedIn?: boolean }[]) if (a.signedIn !== false) out.push(`claude:${a.slot}`);
      for (const p of (k?.providers ?? []) as { keys: { accountId: string }[] }[]) for (const key of p.keys) out.push(key.accountId);
      setIds(out);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!ids) return <Skeleton className="mb-5 h-[50px] rounded-card" />;
  const states = ids.map((id) => {
    const state = health[id]?.state ?? 'ok';
    return state === 'ok' && unsigned.has(id) ? 'login' : state;
  });
  const n = (s: string) => states.filter((x) => x === s).length;
  const broken = proxies.filter((p) => p.check && !p.check.ok).length;

  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border border-line bg-surface px-4 py-3">
      <span className="text-body font-medium text-ink">
        {ids.length} account{ids.length === 1 ? '' : 's'}
      </span>
      <Badge tone="success">{n('ok')} ready</Badge>
      {n('resting') > 0 && <Badge tone="warn">{n('resting')} resting</Badge>}
      {n('login') > 0 && (
        <Badge tone="danger">
          {n('login')} need{n('login') === 1 ? 's' : ''} signing in
        </Badge>
      )}
      {n('off') > 0 && <Badge>{n('off')} off</Badge>}
      <Link href="/settings?tab=proxies" className="ml-auto text-[13.5px] text-ink-3 hover:text-ink">
        {proxies.length} prox{proxies.length === 1 ? 'y' : 'ies'}
        {broken ? <span className="text-danger"> · {broken} not working</span> : null}
      </Link>
    </div>
  );
}
