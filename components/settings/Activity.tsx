'use client';

import { useEffect, useMemo, useState } from 'react';
import { accountLabel } from '@/lib/accounts/service';
import { Badge, Card, Empty, List, Select, type Tone } from '@/components/ui';

interface Event {
  at: number;
  account: string;
  kind: string;
  text: string;
}

const KIND: Record<string, { label: string; tone: Tone }> = {
  'needs-login': { label: 'Needs sign-in', tone: 'danger' },
  'all-resting': { label: 'All resting', tone: 'danger' },
  'proxy-down': { label: 'Proxy down', tone: 'danger' },
  'ip-change': { label: 'IP changed', tone: 'warn' },
  strike: { label: 'Strike', tone: 'warn' },
  rest: { label: 'Resting', tone: 'warn' },
  pace: { label: 'Pace', tone: 'neutral' },
  switch: { label: 'Switched', tone: 'accent' },
  success: { label: 'Back to work', tone: 'success' },
  manual: { label: 'By hand', tone: 'neutral' },
};

/** The kind of account an id belongs to, for the filter ("browser:flow-2" → "Google Flow"). */
function group(id: string): string {
  if (id.startsWith('browser:flow')) return 'Google Flow';
  if (id.startsWith('browser:chatgpt')) return 'ChatGPT · browser';
  if (id.startsWith('browser:meta')) return 'Muse (Meta)';
  if (id.startsWith('codex')) return 'ChatGPT · direct';
  if (id.startsWith('claude')) return 'Claude · plan';
  if (id.startsWith('key')) return 'API keys';
  return 'Other';
}

/** Kind-wide events carry the kind itself ("codex", "browser:flow"); single accounts their id. API keys by name from `keyNames`. */
function who(id: string, keyNames: Record<string, string> = {}): string {
  if (id === 'codex') return 'ChatGPT · direct (all)';
  if (id === 'claude') return 'Claude · plan (all)';
  if (/^browser:[a-z]+$/.test(id)) return `${accountLabel(id)} (all)`;
  if (/^key:[a-z]+$/.test(id)) return `${id.slice(4)} keys (all)`;
  return accountLabel(id, id.startsWith('key:') ? (keyNames[id] ?? `API key ${id.slice(4, 10)}…`) : null);
}

/**
 * Everything that happened to the accounts, newest first: refusals, rests,
 * switches, sign-ins lost, proxies down or changing IP, changes by hand.
 * Read every 30 seconds while open.
 */
export function ActivitySection() {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [groupFilter, setGroupFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  // "Etsy API · .env.local" rather than the key's hashed id.
  const [keyNames, setKeyNames] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/accounts/events?limit=300', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => alive && j && setEvents(j.events))
        .catch(() => {});
    void load();
    void fetch('/api/keys', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { providers?: { name: string; keys: { accountId: string; label: string | null; last4: string | null }[] }[] } | null) => {
        if (!alive || !j?.providers) return;
        const names: Record<string, string> = {};
        for (const p of j.providers) for (const k of p.keys) names[k.accountId] = `${p.name} · ${k.label ?? `••••${k.last4}`}`;
        setKeyNames(names);
      })
      .catch(() => {});
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const groups = useMemo(() => [...new Set((events ?? []).map((e) => group(e.account)))].sort(), [events]);
  const shown = (events ?? []).filter((e) => (groupFilter === 'all' || group(e.account) === groupFilter) && (kindFilter === 'all' || e.kind === kindFilter));

  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5 lg:px-6 lg:pt-6">
        <div className="min-w-0 flex-1 basis-[260px]">
          <h2 className="text-section tracking-tight text-ink">What happened to the accounts</h2>
          <p className="mt-1 text-secondary text-ink-3">Newest first, kept 14 days. Each account’s own history is also under “History” on its card.</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Select controlSize="sm" aria-label="Accounts" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} className="min-w-0 flex-1 sm:w-[180px] sm:flex-none">
            <option value="all">All accounts</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </Select>
          <Select controlSize="sm" aria-label="Kind of event" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} className="min-w-0 flex-1 sm:w-[160px] sm:flex-none">
            <option value="all">Everything</option>
            {Object.entries(KIND).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {!events ? (
        <p className="px-5 py-5 text-body text-ink-3 lg:px-6">Reading…</p>
      ) : !shown.length ? (
        <div className="p-5 lg:p-6">
          <Empty>{events.length ? 'Nothing matches these filters.' : 'Nothing has happened to the accounts yet.'}</Empty>
        </div>
      ) : (
        <List className="mt-4 border-t border-line">
          {shown.map((e, i) => {
            const k = KIND[e.kind] ?? { label: e.kind, tone: 'neutral' as Tone };
            const at = new Date(e.at);
            return (
              <li key={`${e.at}-${i}`} className="grid gap-x-4 gap-y-1 px-5 py-3 text-[13.5px] sm:grid-cols-[132px_minmax(0,1fr)] lg:px-6">
                <span className="tabular-nums text-[13px] text-ink-3" title={at.toLocaleString()}>
                  {at.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge tone={k.tone}>{k.label}</Badge>
                    <span className="min-w-0 max-w-full truncate font-medium text-ink" title={who(e.account, keyNames)}>
                      {who(e.account, keyNames)}
                    </span>
                  </div>
                  <p className="mt-1 break-words text-ink-2">{e.text}</p>
                </div>
              </li>
            );
          })}
        </List>
      )}
    </Card>
  );
}
