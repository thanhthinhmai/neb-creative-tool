'use client';

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { accountService } from '@/lib/accounts/service';
import { Badge, Button, Select, Switch, toast, type Tone } from '@/components/ui';
import { PaceUsage } from './Pacing';

/**
 * The controls every account shares (lib/accounts/health.ts, lib/proxy):
 * its state — in use, resting until when and why, needs sign-in, off — with
 * "Use again", on/off, and the proxy it goes out through. One store for the
 * page, read every 20 seconds and after each change.
 */

export interface HealthRow {
  state: 'ok' | 'resting' | 'login' | 'off';
  reason: string | null;
  until: number | null;
  models: { model: string; until: number; reason: string }[];
}

export interface ProxyRow {
  id: string;
  name: string;
  address: string;
  check: { ok: boolean; ip: string | null; ms: number | null; error: string | null; at: number } | null;
}

interface Snapshot {
  health: Record<string, HealthRow>;
  proxies: ProxyRow[];
  assign: Record<string, string>;
  /** Kind and name of each account that has a proxy. */
  users: Record<string, { service: string; label: string }>;
  loaded: boolean;
}

let snap: Snapshot = { health: {}, proxies: [], assign: {}, users: {}, loaded: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function set(next: Partial<Snapshot>) {
  snap = { ...snap, ...next, loaded: true };
  listeners.forEach((l) => l());
}

export async function refreshAccountControls(): Promise<void> {
  const res = await fetch('/api/accounts/control', { cache: 'no-store' }).catch(() => null);
  const j = res?.ok ? await res.json().catch(() => null) : null;
  if (j) set(j);
}

function subscribe(l: () => void) {
  listeners.add(l);
  if (!timer) {
    void refreshAccountControls();
    timer = setInterval(() => void refreshAccountControls(), 20_000);
  }
  return () => {
    listeners.delete(l);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const EMPTY: Snapshot = { health: {}, proxies: [], assign: {}, users: {}, loaded: false };

export function useAccountControls(): Snapshot {
  return useSyncExternalStore(
    subscribe,
    () => snap,
    () => EMPTY,
  );
}

async function act(body: Record<string, unknown>): Promise<{ ok: boolean; text: string | null }> {
  const res = await fetch('/api/accounts/control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(
    () => null,
  );
  const j = res ? await res.json().catch(() => ({})) : {};
  if (res?.ok) set(j);
  return res?.ok ? { ok: true, text: j.note ?? null } : { ok: false, text: j.error ?? 'Could not change the account.' };
}

function left(until: number, now: number): string {
  const s = Math.max(1, Math.round((until - now) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m >= 90 ? `${Math.round(m / 60)} h` : `${m} min`;
}

/** Ticks once a second while something is counting down. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

interface AccountEventRow {
  at: number;
  account: string;
  kind: string;
  text: string;
}

/** Tone of each event kind (Activity uses the same mapping). */
export const EVENT_TONE: Record<string, Tone> = {
  'needs-login': 'danger',
  'all-resting': 'danger',
  'proxy-down': 'danger',
  'ip-change': 'warn',
  strike: 'warn',
  rest: 'warn',
  pace: 'neutral',
  switch: 'accent',
  success: 'success',
  manual: 'neutral',
};

/** The account's last events (lib/accounts/events.ts), read when opened. */
function History({ id }: { id: string }) {
  const [events, setEvents] = useState<AccountEventRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    void fetch(`/api/accounts/events?account=${encodeURIComponent(id)}&limit=20`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && setEvents(j?.events ?? []))
      .catch(() => alive && setEvents([]));
    return () => {
      alive = false;
    };
  }, [id]);
  if (!events) return <p className="text-caption text-ink-3">Reading…</p>;
  if (!events.length) return <p className="text-caption text-ink-3">Nothing has happened to this account yet.</p>;
  return (
    <ul className="max-h-[240px] divide-y divide-line overflow-y-auto rounded-control border border-line bg-subtle">
      {events.map((e, i) => (
        <li key={`${e.at}-${i}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 py-2 text-[13px] leading-snug">
          <span className="shrink-0 tabular-nums text-ink-3" title={new Date(e.at).toLocaleString()}>
            {new Date(e.at).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </span>
          <Badge tone={EVENT_TONE[e.kind] ?? 'neutral'} className="h-5 shrink-0">
            {e.kind}
          </Badge>
          <span className="min-w-0 flex-1 basis-[200px] break-words text-ink-2">{e.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** A badge whose text truncates, with the full text on hover. */
export function LongBadge({ tone, title, children }: { tone: Tone; title?: string; children: ReactNode }) {
  return (
    <Badge tone={tone} className="min-w-0 max-w-full" title={title}>
      <span className="truncate">{children}</span>
    </Badge>
  );
}

/** The state pill alone (for compact rows). */
export function HealthBadge({ id }: { id: string }) {
  const { health } = useAccountControls();
  const h = health[id];
  const now = useNow(Boolean(h?.until || h?.models.length));
  if (!h) return null;
  const models = h.models.filter((m) => m.until > now);
  const resting = h.state === 'resting' && h.until && h.until > now;
  return (
    <>
      {h.state === 'off' && <Badge>Off</Badge>}
      {h.state === 'login' && (
        <Badge tone="danger" title={h.reason ?? ''}>
          Needs sign-in
        </Badge>
      )}
      {resting && (
        <LongBadge tone="warn" title={`Resting ${left(h.until!, now)}${h.reason ? ` · ${h.reason}` : ''}`}>
          Resting {left(h.until!, now)}
          {h.reason ? ` · ${h.reason}` : ''}
        </LongBadge>
      )}
      {models.map((m) => (
        <LongBadge key={m.model} tone="warn" title={`${m.model} resting ${left(m.until, now)} · ${m.reason}`}>
          {m.model} resting {left(m.until, now)}
        </LongBadge>
      ))}
    </>
  );
}

/**
 * State, "Use again", on/off and the proxy picker for one account.
 * `compact` puts everything on one line (API key rows). `keyProvider`: the
 * service of an API key (its id is only a fingerprint). A proxy another
 * account of the same kind already uses is greyed out: two accounts of one
 * kind on one proxy would show the provider the same IP.
 */
export function AccountControls({
  id,
  compact = false,
  onNote,
  keyProvider,
}: {
  id: string;
  compact?: boolean;
  onNote?: (note: string) => void;
  keyProvider?: string;
}) {
  const { health, proxies, assign, users } = useAccountControls();
  const kind = accountService(id, keyProvider);
  /** Who of this kind already uses each proxy (not this account). */
  const takenBy = (proxyId: string) => Object.entries(assign).find(([other, pid]) => pid === proxyId && other !== id && users[other]?.service === kind)?.[0];
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const h = health[id];
  const now = useNow(Boolean(h?.until || h?.models.length));
  const blocked = h && (h.state === 'login' || (h.state === 'resting' && (h.until ?? 0) > now) || h.models.some((m) => m.until > now));
  const off = h?.state === 'off';
  const proxyId = assign[id] ?? '';
  const proxy = proxies.find((p) => p.id === proxyId);
  const proxyLabel = (p: ProxyRow) => `${p.name}${p.check?.ip ? ` · ${p.check.ip}` : ''}${p.check && !p.check.ok ? ' · not working' : ''}`;

  async function run(body: Record<string, unknown>) {
    setBusy(true);
    const r = await act({ id, ...body });
    setBusy(false);
    if (r.text) {
      toast(r.text, { tone: r.ok ? 'info' : 'error' });
      onNote?.(r.text);
    }
  }

  return (
    <div className={compact ? 'flex min-w-0 flex-wrap items-center gap-2' : 'mt-3 min-w-0 space-y-2'}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <HealthBadge id={id} />
        <PaceUsage id={id} />
        {blocked && (
          <Button size="sm" disabled={busy} onClick={() => void run({ action: 'clear' })} title="Put it back in line now">
            Use again
          </Button>
        )}
        <span title={off ? 'Turned off: left out of every job' : 'On: jobs can run on it'}>
          <Switch className="[&_[role=switch]>span]:left-0" checked={!off} disabled={busy} onChange={(on) => void run({ action: on ? 'on' : 'off' })} label={<span className="text-[13px]">{off ? 'Off' : 'On'}</span>} />
        </span>
        <label className="flex min-w-0 max-w-full items-center gap-2 text-[13px] text-ink-3">
          Proxy
          <Select
            controlSize="sm"
            disabled={busy}
            value={proxyId}
            title={proxy ? proxyLabel(proxy) : 'None (this computer)'}
            onChange={(e) => void run({ action: 'proxy', proxyId: e.target.value || null })}
            className="w-[210px] min-w-0 max-w-full truncate"
          >
            <option value="">None (this computer)</option>
            {proxies.map((p) => {
              const other = takenBy(p.id);
              return (
                <option key={p.id} value={p.id} disabled={Boolean(other)}>
                  {proxyLabel(p)}
                  {other ? ` · used by ${users[other]?.label ?? 'another account'}` : ''}
                </option>
              );
            })}
          </Select>
        </label>
        <a href="/settings?tab=proxies" className="text-[13px] text-ink-3 underline-offset-2 hover:text-ink hover:underline" title="Add, test and manage proxies">
          {proxies.length ? 'Manage proxies' : 'Add a proxy'}
        </a>
        <Button size="sm" variant="ghost" onClick={() => setShowHistory((v) => !v)} title="What happened to this account" aria-expanded={showHistory}>
          {showHistory ? 'Hide history' : 'History'}
        </Button>
      </div>
      {proxy?.check && !proxy.check.ok && <p className="text-[13px] text-danger">Proxy not working: jobs on this account wait.</p>}
      {showHistory && (
        <div className={compact ? 'basis-full' : ''}>
          <History id={id} />
        </div>
      )}
    </div>
  );
}
