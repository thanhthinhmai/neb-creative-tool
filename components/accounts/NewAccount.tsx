'use client';

import { useEffect, useState } from 'react';
import { Badge, Modal } from '@/components/ui';
import { KeyForm, type KeyProvider } from './ApiKeys';

/** A sign-in account the picker offers, and what choosing it does. */
export interface PlanChoice {
  id: string;
  name: string;
  detail: string;
  /** Shown instead of acting when there is nothing to add (e.g. already connected). */
  status?: string | null;
  /** A note that does not stop the choice (e.g. "2 connected · add another"). */
  badge?: string | null;
  run: () => void;
}

const TILE =
  'flex w-full min-w-0 cursor-pointer flex-col items-start gap-1 rounded-control border border-line px-3.5 py-3 text-left transition-colors hover:border-line-strong hover:bg-subtle focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-focus disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent';

function Tile({ name, note, detail, clamp, disabled, onClick }: { name: string; note?: string | null; detail: string; clamp?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={TILE}>
      <span className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="text-[15px] font-medium text-ink">{name}</span>
        {note && (
          <Badge tone="success" className="min-w-0 max-w-full" title={note}>
            <span className="truncate">{note}</span>
          </Badge>
        )}
      </span>
      <span className={`text-[13px] leading-snug text-ink-3 ${clamp ? 'line-clamp-2' : ''}`} title={clamp ? detail : undefined}>
        {detail}
      </span>
    </button>
  );
}

/**
 * "New account": every kind of AI account the tool can use — sign in with a
 * plan you pay for monthly, or an API key billed per use.
 */
export function NewAccountDialog({
  plans,
  initialKey,
  only,
  onClose,
  onKeySaved,
}: {
  plans: PlanChoice[];
  initialKey?: KeyProvider | null;
  /** "New API key": only the services with a key. */
  only?: 'keys' | null;
  onClose: () => void;
  onKeySaved: (note: string) => void;
}) {
  const [providers, setProviders] = useState<KeyProvider[] | null>(null);
  const [picked, setPicked] = useState<KeyProvider | null>(initialKey ?? null);
  const [signedIn, setSignedIn] = useState<Record<string, number>>({});
  const [full, setFull] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    void fetch('/api/keys', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setProviders(j.providers))
      .catch(() => {});
    // The two sign-ins with their own status endpoint: how many accounts each has.
    for (const [id, url] of [
      ['codex', '/api/codex'],
      ['claude', '/api/claude-plan'],
    ] as const) {
      void fetch(url, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const list = Array.isArray(j?.accounts) ? j.accounts : [];
          const n = list.length ? list.filter((a: { signedIn?: boolean }) => a.signedIn ?? true).length : j?.signedIn ? 1 : 0;
          if (alive && n) setSignedIn((s) => ({ ...s, [id]: n }));
          const max = typeof j?.max === 'number' ? j.max : 5;
          if (alive && list.length >= max) setFull((f) => ({ ...f, [id]: `${max} of ${max} added` }));
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, []);

  const group = 'mb-2 text-caption font-semibold uppercase tracking-[0.08em] text-ink-3';
  return (
    <Modal
      open
      onClose={onClose}
      width={620}
      title={picked ? `Add ${picked.name}` : only === 'keys' ? 'New API key' : 'New account'}
      description={
        picked
          ? 'Paste the API key.'
          : only === 'keys'
            ? 'Pick the service — one you already have a key for gets another key, and calls rotate over them.'
            : 'Pick any service, also one already connected: another account or key is added and the work rotates over them.'
      }
    >
      {picked ? (
        <KeyForm
          provider={picked}
          onCancel={() => (initialKey ? onClose() : setPicked(null))}
          onSaved={(note) => {
            onKeySaved(`${picked.name}: ${note}`);
            onClose();
          }}
        />
      ) : (
        <>
          {only !== 'keys' && (
            <>
          <p className={group}>Sign in with your plan</p>
          <div className="mb-5 grid gap-2 sm:grid-cols-2">
            {plans
              .map((p) => (full[p.id] && !p.status ? { ...p, status: full[p.id] } : p))
              .map((p) => (signedIn[p.id] && !p.badge && !p.status ? { ...p, badge: `${signedIn[p.id]} connected · add another` } : p))
              .map((p) => (
                <Tile
                  key={p.id}
                  name={p.name}
                  note={p.status || p.badge}
                  detail={p.detail}
                  disabled={Boolean(p.status)}
                  onClick={() => {
                    onClose();
                    p.run();
                  }}
                />
              ))}
          </div>
            </>
          )}

          <p className={group}>API key · billed per use</p>
          {!providers ? (
            <p className="text-body text-ink-3">Reading…</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {providers.map((p) => (
                <Tile
                  key={p.id}
                  name={p.name}
                  note={p.keys.length > 0 ? `${p.keys.length} key${p.keys.length > 1 ? 's' : ''} · add another` : null}
                  detail={p.use}
                  clamp
                  onClick={() => setPicked(p)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
