'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Card, CardHeader, Input, Segmented, Switch, Table, Td, Th, toast } from '@/components/ui';
import { Details } from './parts';

/**
 * Pacing (lib/accounts/pacing.ts): how fast each kind of account may take
 * jobs, warm-up for new accounts, and — through usePacing — what each account
 * has used. Also the order accounts of a kind are tried in
 * (lib/accounts/priority.ts): OrderSwitch and OrderArrows.
 */

interface Pace {
  gapS: number;
  perHour: number;
  perDay: number;
}

interface Priority {
  mode: 'auto' | 'manual';
  order: string[];
}

interface KindRow {
  kind: string;
  name: string;
  pace: Pace;
  defaults: Pace;
  warmup: boolean;
  warmupDefault: boolean;
  priority: Priority;
}

interface Usage {
  hour: number;
  day: number;
  nextAt: number | null;
  /** The account is new: its warm-up day and the share of the kind's pace it gets. */
  warmup: { day: number; factor: number } | null;
  limits: Pace | null;
}

interface AtOnceRow {
  key: string;
  label: string;
  about: string;
  env: string;
  min: number;
  max: number;
  /** Above it the page warns (no cap: any number can be saved). */
  safe?: number;
  fallback: number;
  value: number;
  source: 'here' | 'env' | 'default';
  envValue: number | null;
}

interface PacingState {
  kinds: KindRow[];
  usage: Record<string, Usage>;
  atOnce: AtOnceRow[];
  loaded: boolean;
}

let snap: PacingState = { kinds: [], usage: {}, atOnce: [], loaded: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function set(next: Omit<PacingState, 'loaded'>) {
  snap = { ...next, atOnce: next.atOnce ?? [], loaded: true };
  listeners.forEach((l) => l());
}

async function refresh() {
  const res = await fetch('/api/accounts/pacing', { cache: 'no-store' }).catch(() => null);
  const j = res?.ok ? await res.json().catch(() => null) : null;
  if (j) set(j);
}

function subscribe(l: () => void) {
  listeners.add(l);
  if (!timer) {
    void refresh();
    timer = setInterval(() => void refresh(), 20_000);
  }
  return () => {
    listeners.delete(l);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const EMPTY: PacingState = { kinds: [], usage: {}, atOnce: [], loaded: false };

export function usePacing(): PacingState {
  return useSyncExternalStore(
    subscribe,
    () => snap,
    () => EMPTY,
  );
}

/** "3 in the last hour · 12 today" for a paced account; nothing for one never used. */
export function PaceUsage({ id }: { id: string }) {
  const { usage } = usePacing();
  const u = usage[id];
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!u?.nextAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [u?.nextAt]);
  if (!u || (!u.hour && !u.day && !u.warmup)) return null;
  const wait = u.nextAt && u.nextAt > now ? Math.ceil((u.nextAt - now) / 1000) : 0;
  return (
    <span className="min-w-0 text-[13px] text-ink-3" title="Jobs started on this account (pacing)">
      {u.hour} in the last hour · {u.day} today
      {u.warmup && (
        <span
          className="text-accent-hover"
          title={
            u.limits
              ? `New account: at most ${u.limits.perHour || '∞'} per hour and ${u.limits.perDay || '∞'} per day, ${u.limits.gapS}s between jobs, until day 4`
              : undefined
          }
        >
          {' '}
          · warming up · day {u.warmup.day} ({Math.round(u.warmup.factor * 100)}% pace)
        </span>
      )}
      {wait ? <span className="text-warn"> · next job in {wait >= 90 ? `${Math.round(wait / 60)} min` : `${wait}s`}</span> : null}
    </span>
  );
}

/** The order accounts are tried: the manual order with any new account after it (as the server applies it). */
function effectiveOrder(p: Priority | undefined, ids: string[]): string[] {
  if (!p || p.mode !== 'manual') return ids;
  const known = p.order.filter((id) => ids.includes(id));
  return [...known, ...ids.filter((id) => !known.includes(id))];
}

async function savePriority(kind: string, body: Partial<Priority>) {
  const res = await fetch('/api/accounts/pacing', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, ...body }),
  }).catch(() => null);
  const j = res?.ok ? await res.json().catch(() => null) : null;
  if (j) set(j);
}

function sortBy<T>(p: Priority | undefined, items: T[], idOf: (item: T) => string): T[] {
  if (!p || p.mode !== 'manual') return items;
  const order = effectiveOrder(p, items.map(idOf));
  return [...items].sort((a, b) => order.indexOf(idOf(a)) - order.indexOf(idOf(b)));
}

/** Sort a kind's accounts the way they are tried (for the cards on the page). */
export function useOrdered<T>(kind: string, items: T[], idOf: (item: T) => string): T[] {
  const { kinds } = usePacing();
  return sortBy(
    kinds.find((k) => k.kind === kind)?.priority,
    items,
    idOf,
  );
}

/** useOrdered for any number of kinds at once: (kind, items, idOf) → items in the order they are tried. */
export function useOrderSorter(): <T>(kind: string, items: T[], idOf: (item: T) => string) => T[] {
  const { kinds } = usePacing();
  return (kind, items, idOf) => sortBy(kinds.find((k) => k.kind === kind)?.priority, items, idOf);
}

/**
 * "Order: Auto | Manual" for a kind. Auto: the kind's own rule (most credits,
 * least used). Manual: the order of the cards, set with ↑ ↓; health and pace
 * still skip an account that cannot take a job.
 */
export function OrderSwitch({ kind, ids, autoRule }: { kind: string; ids: string[]; autoRule: string }) {
  const { kinds } = usePacing();
  const p = kinds.find((k) => k.kind === kind)?.priority;
  if (ids.length < 2 || !p) return null;
  return (
    <span className="ml-auto flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-ink-3" title={p.mode === 'auto' ? autoRule : 'The order of the cards: move them with the arrows'}>
      Order
      <Segmented
        size="sm"
        options={[
          { id: 'auto', label: 'Auto' },
          { id: 'manual', label: 'Manual' },
        ]}
        value={p.mode}
        onChange={(m) => {
          if (m === p.mode) return;
          void savePriority(kind, m === 'auto' ? { mode: 'auto' } : { mode: 'manual', order: effectiveOrder(p, ids) });
        }}
      />
    </span>
  );
}

/** ↑ ↓ on an account card when its kind is in Manual order; sends the whole order (never a single move). */
export function OrderArrows({ kind, id, ids, rank = true }: { kind: string; id: string; ids: string[]; rank?: boolean }) {
  const { kinds } = usePacing();
  const p = kinds.find((k) => k.kind === kind)?.priority;
  if (!p || p.mode !== 'manual' || ids.length < 2) return null;
  const order = effectiveOrder(p, ids);
  const i = order.indexOf(id);
  const last = order.length - 1;
  /** Moves this account to position `to` (0 = tried first); the others keep their order. */
  const moveTo = (to: number) => {
    if (i < 0 || to === i) return;
    const next = order.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
    void savePriority(kind, { order: next });
  };
  const btn =
    'grid size-6 place-items-center rounded-md border border-line-strong bg-surface text-[13px] leading-none text-ink-2 hover:bg-subtle disabled:opacity-30 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus';
  return (
    <span className="inline-flex shrink-0 items-center gap-1" title="Order this account is tried in">
      {rank && <span className="text-caption tabular-nums text-ink-3">#{i + 1}</span>}
      <button type="button" disabled={i <= 0} onClick={() => moveTo(0)} className={btn} aria-label="Move to top" title="Move to top: tried first">
        ⤒
      </button>
      <button type="button" disabled={i <= 0} onClick={() => moveTo(i - 1)} className={btn} aria-label="Try earlier" title="Move up">
        ↑
      </button>
      <button type="button" disabled={i < 0 || i >= last} onClick={() => moveTo(i + 1)} className={btn} aria-label="Try later" title="Move down">
        ↓
      </button>
      <button type="button" disabled={i < 0 || i >= last} onClick={() => moveTo(last)} className={btn} aria-label="Move to bottom" title="Move to bottom: tried last">
        ⤓
      </button>
    </span>
  );
}

function KindEditor({ row }: { row: KindRow }) {
  const [v, setV] = useState<Pace>(row.pace);
  const [busy, setBusy] = useState(false);
  const changed = v.gapS !== row.pace.gapS || v.perHour !== row.pace.perHour || v.perDay !== row.pace.perDay;

  async function save(pace: Partial<Pace> & { warmup?: boolean }) {
    setBusy(true);
    const res = await fetch('/api/accounts/pacing', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: row.kind, ...pace }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => null) : null;
    setBusy(false);
    if (res?.ok && j) {
      set(j);
      toast(`${row.name}: saved.`, { tone: 'success' });
    } else toast(j?.error ?? 'Could not save.', { tone: 'error' });
  }

  const field = (key: keyof Pace, label: string) => (
    <Input
      type="number"
      min={0}
      controlSize="sm"
      aria-label={`${row.name}: ${label}`}
      value={v[key]}
      onChange={(e) => setV({ ...v, [key]: Math.max(0, Math.round(Number(e.target.value) || 0)) })}
      className="w-[76px] text-right tabular-nums"
    />
  );

  const isDefault = v.gapS === row.defaults.gapS && v.perHour === row.defaults.perHour && v.perDay === row.defaults.perDay;
  return (
    <tr>
      <Td className="min-w-[140px] font-medium text-ink">{row.name}</Td>
      <Td numeric>{field('gapS', 'seconds between jobs')}</Td>
      <Td numeric>{field('perHour', 'at most per hour')}</Td>
      <Td numeric>{field('perDay', 'at most per day')}</Td>
      <Td>
        <span className="relative inline-block" title="A new account runs at 30% of these limits on day 1, 50% on day 2, 70% on day 3 (and twice the wait), then in full. Accounts already here are not slowed.">
          <Switch className="[&_[role=switch]>span]:left-0" checked={row.warmup} disabled={busy} onChange={(on) => void save({ warmup: on })} label={<span className="sr-only">Warm up new {row.name} accounts</span>} />
        </span>
      </Td>
      <Td className="text-right">
        <span className="inline-flex items-center justify-end gap-1.5">
          {!isDefault && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setV(row.defaults);
                void save(row.defaults);
              }}
            >
              Defaults
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={busy || !changed} onClick={() => void save(v)}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </span>
      </Td>
    </tr>
  );
}

/** The pace of each kind of account, editable. */
export function PacingSection() {
  const { kinds, loaded } = usePacing();
  return (
    <Card>
      <CardHeader
        title="Limits per kind of account"
        description="Each account waits between jobs and takes at most so many an hour and a day; then jobs go to another account of the kind. 0 = no limit. API keys are not paced."
      />
      {!loaded ? (
        <p className="text-body text-ink-3">Reading…</p>
      ) : (
        <Table className="min-w-[640px]">
          <thead>
            <tr>
              <Th>Kind</Th>
              <Th numeric>Wait (s)</Th>
              <Th numeric>Per hour</Th>
              <Th numeric>Per day</Th>
              <Th>Warm-up</Th>
              <Th className="relative">
                <span className="sr-only">Save</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((row) => (
              <KindEditor key={`${row.kind}:${row.pace.gapS}:${row.pace.perHour}:${row.pace.perDay}`} row={row} />
            ))}
          </tbody>
        </Table>
      )}
      <div className="mt-4">
        <Details summary="Why pacing, and how warm-up works">
          <p>
            Providers ban accounts for how they are used more than for where they come from: a steady stream of jobs from one account, around the clock, looks like
            a bot.
          </p>
          <p>Warm-up: a new account gets 30% of the limits on its first day, 50% on the second, 70% on the third (and twice the wait), then the full pace.</p>
        </Details>
      </div>
    </Card>
  );
}

function AtOnceEditor({ row }: { row: AtOnceRow }) {
  const [v, setV] = useState(row.value);
  const [busy, setBusy] = useState(false);

  async function save(value: number | null) {
    setBusy(true);
    const res = await fetch('/api/accounts/pacing', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ atOnce: { [row.key]: value } }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => null) : null;
    setBusy(false);
    if (res?.ok && j) {
      set(j);
      toast(`${row.label}: saved — the worker uses it from its next job.`, { tone: 'success' });
    } else toast(j?.error ?? 'Could not save.', { tone: 'error' });
  }

  const from =
    row.source === 'here' ? 'set here' : row.source === 'env' ? `from .env.local (${row.env}=${row.envValue})` : `default (${row.fallback})`;
  return (
    <tr>
      <Td className="min-w-[200px] py-2.5">
        <div className="font-medium text-ink">{row.label}</div>
        <div className="text-[13px] text-ink-3">{row.about}</div>
        {row.safe !== undefined && v > row.safe && (
          <div className="mt-1 text-[13px] text-warn">Above {row.safe}: more refusals, rate limits or flagged accounts are likely.</div>
        )}
      </Td>
      <Td numeric>
        <Input
          type="number"
          min={row.min}
          max={row.max}
          controlSize="sm"
          aria-label={row.label}
          value={v}
          onChange={(e) => setV(Math.max(row.min, Math.min(row.max, Math.round(Number(e.target.value) || row.min))))}
          className="w-[76px] text-right tabular-nums"
        />
      </Td>
      <Td className="text-[13px] text-ink-3 whitespace-nowrap">
        {row.safe !== undefined ? `any · safe ≤ ${row.safe}` : `${row.min}–${row.max}`} · {from}
      </Td>
      <Td className="text-right">
        <span className="inline-flex items-center justify-end gap-1.5">
          {row.source === 'here' && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} title={`Back to ${row.env} in .env.local, else ${row.fallback}`}>
              Reset
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={busy || v === row.value} onClick={() => void save(v)}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </span>
      </Td>
    </tr>
  );
}

/** Jobs at the same time: clips per Flow account, clips a run starts at once, remakes at once (lib/accounts/atOnce.ts). */
export function AtOnceSection() {
  const { atOnce, loaded } = usePacing();
  return (
    <Card>
      <CardHeader
        title="At the same time"
        description="How many clips and remakes run together: type any number. The account limits below still apply: a Flow account never takes more clips than its own number, and waits its seconds between jobs; an API service never more than its own."
      />
      {!loaded ? (
        <p className="text-body text-ink-3">Reading…</p>
      ) : !atOnce.length ? (
        <p className="text-body text-warn">The server answered without these settings: it still runs older code. Restart the app (quit and reopen it, or restart npm run dev), then reload this page.</p>
      ) : (
        <Table className="min-w-[640px]">
          <thead>
            <tr>
              <Th>Setting</Th>
              <Th numeric>At once</Th>
              <Th>Suggested · where it comes from</Th>
              <Th className="relative">
                <span className="sr-only">Save</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {atOnce.map((row) => (
              <AtOnceEditor key={`${row.key}:${row.value}:${row.source}`} row={row} />
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
