'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Empty, Input, Modal, Notice, Segmented, Textarea, confirmDialog, toast } from '@/components/ui';
import { AccountControls, useAccountControls } from './AccountControls';
import { AccountRow, AccountRows, ProviderCard } from './parts';

export interface KeyRow {
  id: string;
  label: string | null;
  last4: string;
  source: 'saved' | 'env';
  /** The key's own server (a proxy such as 9router), when it has one. */
  baseUrl?: string | null;
  /** For the shared controls: health, on/off, proxy. */
  accountId: string;
}

export interface KeyProvider {
  id: string;
  env: string;
  name: string;
  use: string;
  placeholder: string;
  link: string;
  /** Keys of this service can belong to a proxy with its own server: whose service it is, and an example address. */
  baseUrl?: { vendor: string; example: string; required?: boolean } | null;
  keys: KeyRow[];
}

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Paste a key (and a name for it), test it with the service, add it. */
export function KeyForm({ provider, onSaved, onCancel }: { provider: KeyProvider; onSaved: (note: string) => void; onCancel: () => void }) {
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [many, setMany] = useState(false);
  const [text, setText] = useState('');
  const [results, setResults] = useState<{ line: number; label: string | null; last4: string | null; status: string; detail: string }[] | null>(null);
  const count = provider.keys.length;

  /** Several keys, one per line: each tested and added; a result per line (last 4 characters only). */
  async function saveMany() {
    setBusy(true);
    setError(null);
    setResults(null);
    const res = await fetch('/api/keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: provider.id, bulk: text, baseUrl }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Could not add the keys.');
      return;
    }
    setText('');
    setResults(j.results);
  }

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: provider.id, key, label, baseUrl }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Could not save the key.');
      return;
    }
    setKey('');
    onSaved(j.check?.detail ?? 'Saved.');
  }

  return (
    <div className="space-y-3">
      <p className="text-[13.5px] text-ink-2">{provider.use}</p>
      {count > 0 && (
        <Notice tone="info">
          {count} key{count > 1 ? 's' : ''} already. This one is added after {count > 1 ? 'them' : 'it'}: calls use the first key and move to the next when one is
          refused, out of credits or rate limited.
        </Notice>
      )}
      <Segmented
        size="sm"
        options={[
          { id: 'one', label: 'One key' },
          { id: 'many', label: 'Several (one per line)' },
        ]}
        value={many ? 'many' : 'one'}
        onChange={(m) => setMany(m === 'many')}
      />
      {provider.baseUrl && (
        <div className="space-y-1">
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={`Base URL${provider.baseUrl.required ? '' : ' (optional)'} — e.g. ${provider.baseUrl.example}`}
            aria-label="Base URL"
            className="font-mono"
            spellCheck={false}
            autoComplete="off"
          />
          <p className="text-[13px] text-ink-3">
            {provider.baseUrl.required
              ? `The API address of ${provider.baseUrl.vendor} the key was bought from (on its dashboard): the key is tested and used there.`
              : `Empty for a key from ${provider.baseUrl.vendor} itself. For a key bought from a proxy (9router, nexusmmo…), its API address: the key is tested and used there.`}
            {many && ' Applies to every key in the list.'}
          </p>
        </div>
      )}
      {many ? (
        <>
          <Textarea
            autoFocus
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`One key per line; a name first if you like:\n${provider.placeholder}\nwork account | ${provider.placeholder}`}
            className="font-mono text-[13.5px] [-webkit-text-security:disc]"
            spellCheck={false}
            autoComplete="off"
          />
          {results && (
            <ul className="divide-y divide-line rounded-control border border-line text-[13px]">
              {results.map((r) => (
                <li key={r.line} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
                  <span className="w-12 shrink-0 text-ink-3">line {r.line}</span>
                  {r.label && (
                    <span className="min-w-0 max-w-full truncate font-medium text-ink" title={r.label}>
                      {r.label}
                    </span>
                  )}
                  {r.last4 && <span className="font-mono text-caption text-ink-3">••••{r.last4}</span>}
                  <Badge tone={r.status === 'added' ? 'success' : r.status === 'duplicate' ? 'neutral' : 'danger'}>
                    {r.status === 'added' ? 'Added' : r.status === 'duplicate' ? 'Already on the list' : r.status === 'refused' ? 'Refused' : 'Not a key'}
                  </Badge>
                  {(r.status === 'added' || r.status === 'refused') && r.detail && <span className="min-w-0 basis-full break-words text-caption text-ink-3">{r.detail}</span>}
                </li>
              ))}
            </ul>
          )}
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button
              variant="ghost"
              onClick={() =>
                results?.some((r) => r.status === 'added') ? onSaved(`${results.filter((r) => r.status === 'added').length} key(s) added.`) : onCancel()
              }
            >
              {results ? 'Done' : 'Cancel'}
            </Button>
            <Button variant="primary" disabled={!text.trim() || busy} onClick={() => void saveMany()}>
              {busy ? 'Testing…' : 'Test and add all'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <Input
            type="password"
            autoFocus
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && key.trim() && !busy && void save()}
            placeholder={provider.placeholder}
            aria-label="API key"
            className="font-mono"
          />
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name (optional) — e.g. the account's email" maxLength={60} aria-label="Name" />
          <p className="text-[13px] text-ink-3">
            {provider.link ? (
              <>
                Get one at{' '}
                <a href={provider.link} target="_blank" rel="noreferrer" className="break-all text-ink-2 underline underline-offset-2">
                  {provider.link.replace(/^https:\/\//, '')}
                </a>
                .{' '}
              </>
            ) : null}
            Kept on this computer only, tested before it is added.
          </p>
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!key.trim() || busy} onClick={() => void save()}>
              {busy ? 'Testing…' : 'Test and add'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** The API-key accounts: every key of every service, in the order calls try them. */
export function ApiKeysSection({ version, onAdd, onNew }: { version: number; onAdd: (provider: KeyProvider) => void; onNew?: () => void }) {
  const [providers, setProviders] = useState<KeyProvider[] | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch('/api/keys', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setProviders(j.providers))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [version]);

  async function send(method: 'PATCH' | 'DELETE', body: Record<string, unknown>, done: string) {
    const res = await fetch('/api/keys', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = res ? await res.json().catch(() => null) : null;
    if (res?.ok && j) setProviders(j.providers);
    toast(res?.ok ? done : (j?.error ?? 'Could not change the key.'), { tone: res?.ok ? 'success' : 'error' });
  }

  const [renaming, setRenaming] = useState<{ p: KeyProvider; k: KeyRow } | null>(null);
  const [newName, setNewName] = useState('');
  async function rename() {
    if (!renaming) return;
    const { p, k } = renaming;
    const label = newName.trim() || null;
    setRenaming(null);
    await send('PATCH', { provider: p.id, id: k.id, label }, label ? `Renamed to ${label}.` : `${p.name} · Key ••••${k.last4}: name cleared.`);
  }

  async function remove(p: KeyProvider, k: KeyRow) {
    const ok = await confirmDialog({
      title: `Remove ${p.name} · ${name(k)}?`,
      message: 'Calls stop using this key. The key itself stays valid at the provider.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) void send('DELETE', { provider: p.id, id: k.id }, `${p.name} · ${name(k)} removed.`);
  }

  const { health } = useAccountControls();
  // Can this key take a call now (not off, not refused, not resting)?
  const free = (k: KeyRow) => {
    const h = health[k.accountId];
    return !h || (h.state === 'ok' && !h.models.length);
  };
  const name = (k: KeyRow) => k.label ?? `Key ••••${k.last4}`;
  const set = (providers ?? []).filter((p) => p.keys.length);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="min-w-0 flex-1 basis-[320px] text-secondary text-ink-3">
          Services billed per use. A service can have several keys: calls use the first and move to the next when one is refused, out of credits or rate limited.
        </p>
        {onNew && (
          <Button size="sm" variant="primary" onClick={onNew}>
            New API key
          </Button>
        )}
      </div>
      {!providers ? (
        <p className="text-body text-ink-3">Reading…</p>
      ) : !set.length ? (
        <Empty title="No API key yet">Add one with “New API key”.</Empty>
      ) : (
        set.map((p) => (
          <ProviderCard
            key={p.id}
            title={p.name}
            badges={<Badge>{`${p.keys.length} key${p.keys.length > 1 ? 's' : ''}`}</Badge>}
            description={p.use}
            actions={
              <Button size="sm" onClick={() => onAdd(p)}>
                Add key
              </Button>
            }
          >
            <AccountRows>
              {p.keys.map((k, i) => (
                <AccountRow
                  key={k.id}
                  name={
                    <>
                      <span className="mr-2 text-caption tabular-nums text-ink-3">{i + 1}</span>
                      {name(k)}
                    </>
                  }
                  nameTitle={k.label ? `${k.label} · Key ••••${k.last4}` : name(k)}
                  badges={
                    <>
                      {k.label && <span className="font-mono text-caption text-ink-3">••••{k.last4}</span>}
                      {k.baseUrl && <Badge title={k.baseUrl}>{host(k.baseUrl)}</Badge>}
                      {k.source === 'env' && <Badge title="Set in the app's .env.local file on this computer: change or remove it there">Built-in</Badge>}
                      {i === p.keys.findIndex(free) && <Badge tone="success">In use</Badge>}
                    </>
                  }
                  menuLabel={`More for ${name(k)}`}
                  menu={
                    k.source === 'saved'
                      ? [
                          i > 0 && { label: 'Move to top', onSelect: () => void send('PATCH', { provider: p.id, id: k.id, first: true }, `${name(k)} is tried first now.`) },
                          { label: 'Rename', onSelect: () => { setRenaming({ p, k }); setNewName(k.label ?? ''); } },
                          { label: 'Remove', danger: true, onSelect: () => void remove(p, k) },
                        ]
                      : []
                  }
                >
                  <div className="mt-2">
                    <AccountControls id={k.accountId} keyProvider={p.id} compact />
                  </div>
                </AccountRow>
              ))}
            </AccountRows>
          </ProviderCard>
        ))
      )}
      <Modal
        open={Boolean(renaming)}
        onClose={() => setRenaming(null)}
        title={renaming ? `Rename ${renaming.p.name} · Key ••••${renaming.k.last4}` : ''}
        description="Leave it empty to show the key's last four characters."
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void rename()}>
              Save
            </Button>
          </>
        }
      >
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void rename()}
          placeholder="Name — e.g. the account's email"
          maxLength={60}
          aria-label="Name"
          data-autofocus
        />
      </Modal>
    </div>
  );
}
