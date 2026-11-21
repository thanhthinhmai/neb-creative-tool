'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, Checkbox, Empty, Input, Menu, Modal, Notice, Segmented, Textarea, confirmDialog, cx, type Tone } from '@/components/ui';
import { LongBadge, refreshAccountControls } from './AccountControls';
import { Details } from './parts';

interface Proxy {
  id: string;
  name: string;
  address: string;
  check: { ok: boolean; ip: string | null; ms: number | null; error: string | null; at: number } | null;
  history: { ok: boolean; ip: string | null; at: number }[];
  ipChange: { from: string; to: string; at: number; acknowledged: boolean } | null;
  sameAsOwn: boolean;
  accounts: string[];
}

interface BulkLine {
  line: number;
  name: string | null;
  address: string | null;
  status: 'added' | 'duplicate' | 'bad' | 'not-working';
  ip: string | null;
  error: string | null;
}

interface Plan {
  plan: { account: string; label: string; proxyId: string; proxyName: string; ip: string | null }[];
  left: { account: string; label: string }[];
  alreadySet: number;
  workingProxies: number;
  notWorking: number;
  sameAsOwn: number;
}

/** "3 min ago", "2 h ago", for the last check. */
function ago(at: number, now: number): string {
  const m = Math.round((now - at) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/** The proxy list's columns on a tablet and up (a phone stacks each row). */
const PROXY_COLS = 'md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]';

const clock = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** "browser:flow-2" → "Google Flow #2", "key:…" → the key's name from `keyNames` ("an API key" without), for the "used by" line. */
function accountName(id: string, keyNames: Record<string, string> = {}): string {
  const [kind, rest] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
  if (kind === 'browser') {
    const m = /^([a-z]+)(?:-(\d+))?$/.exec(rest);
    const base = m?.[1] === 'flow' ? 'Google Flow' : m?.[1] === 'chatgpt' ? 'ChatGPT' : rest;
    return m?.[2] ? `${base} #${m[2]}` : base;
  }
  if (kind === 'codex') return `ChatGPT direct #${rest}`;
  if (kind === 'claude') return `Claude plan #${rest}`;
  if (kind === 'key') return keyNames[id] ?? 'an API key';
  return id;
}

/** The service an account belongs to: two accounts of one service on one IP is what the warning is about. */
const serviceOf = (id: string) => (id.startsWith('browser:') ? id.replace(/-\d+$/, '') : id.startsWith('key:') ? 'key' : id.split(':')[0]);

/**
 * The proxies accounts can go out through. Each account picks one in its own
 * card ("Proxy"); this list adds, tests and removes them, and warns when two
 * accounts of one service would show the same IP.
 */
export function ProxiesSection() {
  const [proxies, setProxies] = useState<Proxy[] | null>(null);
  const [ownIp, setOwnIp] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [many, setMany] = useState(false);
  const [text, setText] = useState('');
  const [bulk, setBulk] = useState<{ results: BulkLine[]; sameIp: { ip: string; lines: number[] }[] } | null>(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "now" for the ago labels, set whenever the list is (re)loaded: no clock read during render.
  const [now, setNow] = useState(0);
  // API keys by name in "Used by" ("Etsy API · .env.local"), not "an API key".
  const [keyNames, setKeyNames] = useState<Record<string, string>>({});
  const named = (id: string) => accountName(id, keyNames);
  const [editing, setEditing] = useState<Proxy | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');

  useEffect(() => {
    let alive = true;
    void fetch('/api/keys', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { providers?: { name: string; keys: { accountId: string; label: string | null; last4: string | null }[] }[] } | null) => {
        if (!alive || !j?.providers) return;
        const names: Record<string, string> = {};
        for (const p of j.providers) for (const k of p.keys) names[k.accountId] = `${p.name} · ${k.label ?? `••••${k.last4}`}`;
        setKeyNames(names);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function saveEdit() {
    if (!editing) return;
    const p = editing;
    const body: Record<string, unknown> = { id: p.id };
    if (editName.trim() && editName.trim() !== p.name) body.name = editName.trim();
    if (editUrl.trim()) body.url = editUrl.trim();
    setEditing(null);
    if (Object.keys(body).length > 1) await send('PATCH', body, p.id);
  }

  useEffect(() => {
    let alive = true;
    void fetch('/api/proxies?ip', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive || !j) return;
        setProxies(j.proxies);
        setOwnIp(j.ownIp);
        setNow(Date.now());
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function send(method: string, body: Record<string, unknown>, key: string) {
    if (method === 'GET_NOOP') {
      const j = await fetch('/api/proxies', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (j) {
        setProxies(j.proxies);
        setNow(Date.now());
      }
      void refreshAccountControls();
      return true;
    }
    setBusy(key);
    setError(null);
    const res = await fetch('/api/proxies', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'Could not change the proxy.');
      return false;
    }
    setProxies(j.proxies);
    setNow(Date.now());
    void refreshAccountControls();
    return true;
  }

  async function add() {
    if (await send('POST', { url, name }, 'add')) {
      setUrl('');
      setName('');
      setAdding(false);
    }
  }

  /** Many at once: each line added and tested; a result per line (the passwords never come back). */
  async function addMany() {
    setBusy('add');
    setError(null);
    setBulk(null);
    const res = await fetch('/api/proxies', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'bulk', text }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'Could not add the proxies.');
      return;
    }
    setProxies(j.proxies);
    setNow(Date.now());
    setBulk({ results: j.results, sameIp: j.sameIp });
    setText('');
    void refreshAccountControls();
  }

  // Accounts of one service sharing an exit IP (no proxy = this computer's IP).
  const shared: string[] = [];
  if (proxies) {
    const byIp = new Map<string, string[]>();
    for (const p of proxies) {
      const ip = p.check?.ip ?? `proxy:${p.id}`;
      for (const a of p.accounts) byIp.set(`${serviceOf(a)}|${ip}`, [...(byIp.get(`${serviceOf(a)}|${ip}`) ?? []), a]);
    }
    for (const [k, list] of byIp)
      if (list.length > 1 && !k.startsWith('key|'))
        shared.push(`${list.map(named).join(' and ')} go out through the same IP (${k.split('|')[1].replace(/^proxy:.*/, 'one proxy')}).`);
  }

  async function remove(p: Proxy) {
    const ok = await confirmDialog({
      title: `Remove proxy “${p.name}”?`,
      message: p.accounts.length ? `${p.accounts.length} ${p.accounts.length === 1 ? 'account goes' : 'accounts go'} back to this computer's IP.` : 'No account uses it.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) void send('DELETE', { id: p.id }, p.id);
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Your proxies"
          description={`Give each account its own proxy so accounts of one service do not all come from this computer’s IP${ownIp ? ` (${ownIp})` : ''}. Pick it on the account’s card.`}
          actions={
            !adding && (
              <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                Add proxy
              </Button>
            )
          }
        />

        {adding && (
          <div className="mb-4 space-y-3 rounded-control border border-line bg-subtle p-4">
            <Segmented
              size="sm"
              options={[
                { id: 'one', label: 'One' },
                { id: 'many', label: 'Many (paste a list)' },
              ]}
              value={many ? 'many' : 'one'}
              onChange={(m) => setMany(m === 'many')}
            />
            {many ? (
              <>
                <Textarea
                  autoFocus
                  rows={6}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  aria-label="Proxies, one per line"
                  placeholder={
                    'One proxy per line, any of:\nhost:port:user:pass\nhttp://user:pass@host:port\nUS residential 1 | socks5://user:pass@host:port\nhost:port:user:pass # VN home 2'
                  }
                  className="font-mono text-[13.5px]"
                />
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                    Close
                  </Button>
                  <Button size="sm" variant="primary" disabled={!text.trim() || busy === 'add'} onClick={() => void addMany()}>
                    {busy === 'add' ? 'Adding and testing…' : 'Add all and test'}
                  </Button>
                </div>
                {bulk && <BulkResults bulk={bulk} />}
              </>
            ) : (
              <>
                <Input
                  autoFocus
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  aria-label="Proxy address"
                  placeholder="http://user:pass@host:port · socks5://host:port · host:port:user:pass"
                  className="font-mono text-[13.5px]"
                />
                <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" placeholder="Name (optional) — e.g. US residential 1" />
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                    Cancel
                  </Button>
                  <Button size="sm" variant="primary" disabled={!url.trim() || busy === 'add'} onClick={() => void add()}>
                    {busy === 'add' ? 'Testing…' : 'Add and test'}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {(error || shared.length > 0) && (
          <div className="mb-4 space-y-2">
            {error && <Notice tone="danger">{error}</Notice>}
            {shared.map((s) => (
              <Notice key={s} tone="warn">
                {s} Give them different proxies.
              </Notice>
            ))}
          </div>
        )}

        {!proxies ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : !proxies.length ? (
          !adding && <Empty title="No proxy yet">Every account goes out through this computer’s IP. Add one proxy per account.</Empty>
        ) : (
          <div role="table" aria-label="Proxies" className="text-[14px]">
            <div role="row" className={`hidden h-10 items-center gap-x-4 border-b border-line text-caption font-medium text-ink-3 md:grid ${PROXY_COLS}`}>
              <span role="columnheader">Proxy</span>
              <span role="columnheader">Exit IP</span>
              <span role="columnheader">Used by</span>
              <span role="columnheader" className="sr-only">
                Actions
              </span>
            </div>
            {proxies.map((p) => {
              const own = Boolean(p.check?.ok && (p.sameAsOwn || (ownIp && p.check.ip === ownIp)));
              const usedBy = p.accounts.length ? p.accounts.map(named).join(', ') : 'Not used yet';
              const history = p.history.length > 1 ? p.history.map((h) => (h.ok ? h.ip : '✕')).join(' → ') : null;
              const alert = p.ipChange && !p.ipChange.acknowledged;
              return (
                <div role="row" key={p.id} className="border-b border-line py-3 last:border-0">
                  <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 ${PROXY_COLS}`}>
                    <div role="cell" className="min-w-0">
                      <p className="truncate font-medium text-ink" title={p.name}>
                        {p.name}
                      </p>
                      <p className="truncate font-mono text-caption text-ink-3" title={p.address}>
                        {p.address}
                      </p>
                    </div>
                    <div role="cell" className="order-3 col-span-2 min-w-0 md:order-none md:col-span-1">
                      {p.check ? (
                        p.check.ok ? (
                          <span className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={own ? 'warn' : 'success'} title={own ? 'The same IP as this computer: the proxy hides nothing' : `Exit IP ${p.check.ip}`}>
                              {p.check.ip}
                            </Badge>
                            <span className="text-caption tabular-nums text-ink-3">{p.check.ms} ms</span>
                            {own && <span className="text-caption text-warn">same as this computer</span>}
                          </span>
                        ) : (
                          <LongBadge tone="danger" title={p.check.error ?? 'Not working'}>
                            Not working{p.check.error ? ` · ${p.check.error}` : ''}
                          </LongBadge>
                        )
                      ) : (
                        <span className="text-caption text-ink-3">Not tested</span>
                      )}
                      {p.check && now > 0 && <p className="mt-1 text-caption text-ink-3">checked {ago(p.check.at, now)}</p>}
                    </div>
                    <div role="cell" className="order-4 col-span-2 min-w-0 md:order-none md:col-span-1">
                      <p className={cx('line-clamp-2 break-words text-[13px]', p.accounts.length ? 'text-ink-2' : 'text-ink-3')} title={usedBy}>
                        <span className="text-ink-3 md:hidden">Used by: </span>
                        {usedBy}
                      </p>
                    </div>
                    <div role="cell" className="order-2 flex items-center justify-end gap-1.5 md:order-none">
                      <Button size="sm" disabled={Boolean(busy)} onClick={() => void send('POST', { action: 'test', id: p.id }, p.id)}>
                        {busy === p.id ? 'Testing…' : 'Test'}
                      </Button>
                      <Menu
                        label={`More for ${p.name}`}
                        items={[
                          { label: 'Edit', disabled: Boolean(busy), onSelect: () => { setEditing(p); setEditName(p.name); setEditUrl(''); } },
                          { label: 'Remove', danger: true, disabled: Boolean(busy), onSelect: () => void remove(p) },
                        ]}
                      />
                    </div>
                  </div>
                  {alert && p.ipChange && (
                    <Notice
                      tone="warn"
                      className="mt-3"
                      action={
                        <Button size="sm" disabled={Boolean(busy)} onClick={() => void send('PATCH', { id: p.id, ack: true }, p.id)}>
                          OK, keep it
                        </Button>
                      }
                    >
                      IP changed {p.ipChange.from} → {p.ipChange.to} at {clock(p.ipChange.at)}.
                      {p.accounts.length ? ` ${p.accounts.map(named).join(', ')} now show a different IP.` : ''} A rotating proxy makes accounts jump between
                      IPs — use a sticky (static) one.
                    </Notice>
                  )}
                  {history && (
                    <p
                      className="mt-2 line-clamp-2 break-all font-mono text-caption text-ink-3"
                      title={p.history.map((h) => `${clock(h.at)} ${h.ok ? h.ip : 'failed'}`).join('\n')}
                    >
                      IP history: {history}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

        )}
        <div className="mt-4">
          <Details summary="How proxies are used">
            <p>An account with a proxy only ever goes out through it: when the proxy is down, its jobs wait.</p>
            <p>Use one proxy per account, and keep using the same one — an account that jumps between countries looks worse than one on a steady home IP.</p>
          </Details>
        </div>
      </Card>

      {proxies && proxies.length > 0 && <AutoAssign onDone={() => void send('GET_NOOP', {}, 'noop')} />}
      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing ? `Edit proxy “${editing.name}”` : ''}
        description={editing ? `Now ${editing.address}. A new address is tested right away; leave it empty to keep this one.` : ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!editName.trim()} onClick={() => void saveEdit()}>
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder="Name" maxLength={60} aria-label="Name" data-autofocus />
          <Input
            value={editUrl}
            onChange={(e) => setEditUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void saveEdit()}
            placeholder="New address (optional) — e.g. http://user:pass@1.2.3.4:8080"
            aria-label="New address"
            autoComplete="off"
          />
        </div>
      </Modal>
    </div>
  );
}

const STATUS: Record<BulkLine['status'], { label: string; tone: Tone }> = {
  added: { label: 'Added', tone: 'success' },
  duplicate: { label: 'Already on the list', tone: 'neutral' },
  bad: { label: 'Not a proxy', tone: 'danger' },
  'not-working': { label: 'Added, but not working', tone: 'warn' },
};

/** A result per pasted line. */
function BulkResults({ bulk }: { bulk: { results: BulkLine[]; sameIp: { ip: string; lines: number[] }[] } }) {
  const n = (k: BulkLine['status']) => bulk.results.filter((r) => r.status === k).length;
  return (
    <div className="space-y-2">
      <p className="text-[13px] text-ink-2">
        {n('added')} added and working, {n('not-working')} not working, {n('duplicate')} already there, {n('bad')} not understood
      </p>
      <ul className="max-h-[240px] divide-y divide-line overflow-y-auto rounded-control border border-line bg-surface text-[13px]">
        {bulk.results.map((r) => (
          <li key={r.line} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
            <span className="w-12 shrink-0 tabular-nums text-ink-3">line {r.line}</span>
            {r.name && (
              <span className="min-w-0 max-w-full truncate font-medium text-ink" title={r.name}>
                {r.name}
              </span>
            )}
            {r.address && (
              <span className="min-w-0 max-w-full truncate font-mono text-caption text-ink-3" title={r.address}>
                {r.address}
              </span>
            )}
            <Badge tone={STATUS[r.status].tone}>{r.status === 'added' ? `IP ${r.ip}` : STATUS[r.status].label}</Badge>
            {r.error && r.status !== 'duplicate' && <span className="min-w-0 basis-full break-words text-caption text-ink-3">{r.error}</span>}
          </li>
        ))}
      </ul>
      {bulk.sameIp.map((g) => (
        <Notice key={g.ip} tone="warn">
          Lines {g.lines.join(', ')} go out through the same IP ({g.ip}): they count as one proxy — do not give them to two accounts of one kind.
        </Notice>
      ))}
    </div>
  );
}

/**
 * "Give every account its own proxy": a plan for every account without one
 * (a working proxy no account of its kind uses, unused ones first), shown
 * first, then applied one account at a time through the control route — which
 * refuses two accounts of a kind on one proxy and reopens browser windows.
 */
function AutoAssign({ onDone }: { onDone: () => void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [keys, setKeys] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function preview(withKeys = keys) {
    setBusy(true);
    setError(null);
    setResult(null);
    const j = await fetch(`/api/proxies/auto${withKeys ? '?keys=1' : ''}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    setBusy(false);
    if (!j) setError('Could not work out a plan.');
    else setPlan(j);
  }

  async function apply() {
    if (!plan) return;
    setBusy(true);
    const out: { ok: boolean; text: string }[] = [];
    for (const p of plan.plan) {
      const res = await fetch('/api/accounts/control', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: p.account, action: 'proxy', proxyId: p.proxyId }),
      }).catch(() => null);
      const j = res ? await res.json().catch(() => ({})) : {};
      out.push(res?.ok ? { ok: true, text: `${p.label} → ${p.proxyName}${j.note ? ` (${j.note})` : ''}` } : { ok: false, text: `${p.label}: ${j.error ?? 'not changed'}` });
    }
    setBusy(false);
    setPlan(null);
    setResult(out);
    onDone();
  }

  return (
    <Card>
      <CardHeader
        title="Give every account its own proxy"
        description="Works out a plan for every account without a proxy. Nothing changes until you apply it."
        actions={
          <Button size="sm" disabled={busy} onClick={() => void preview()}>
            {busy && !plan ? 'Working it out…' : plan ? 'Work it out again' : 'Show the plan'}
          </Button>
        }
      />
      <Checkbox
        label="API keys too"
        checked={keys}
        onChange={(e) => {
          setKeys(e.target.checked);
          if (plan) void preview(e.target.checked);
        }}
      />
      {error && (
        <Notice tone="danger" className="mt-3">
          {error}
        </Notice>
      )}
      {plan && (
        <div className="mt-4 space-y-3 text-[13.5px]">
          {plan.plan.length ? (
            <ul className="divide-y divide-line rounded-control border border-line">
              {plan.plan.map((p) => (
                <li key={p.account} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
                  <span className="font-medium text-ink">{p.label}</span>
                  <span className="text-ink-3" aria-hidden>
                    →
                  </span>
                  <span className="min-w-0 max-w-full truncate" title={p.proxyName}>
                    {p.proxyName}
                  </span>
                  {p.ip && <span className="font-mono text-caption text-ink-3">{p.ip}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-ink-2">Nothing to do{plan.alreadySet ? `: ${plan.alreadySet} account(s) already have a proxy` : ''}.</p>
          )}
          {plan.left.length > 0 && (
            <Notice tone="warn">
              Not enough proxies for {plan.left.map((l) => l.label).join(', ')} — add more (one per account of a kind)
              {plan.notWorking ? `; ${plan.notWorking} proxy(ies) are not working and were left out` : ''}
              {plan.sameAsOwn ? `; ${plan.sameAsOwn} show this computer's own IP and were left out` : ''}.
            </Notice>
          )}
          <p className="text-[13px] text-ink-3">Browser accounts (Flow, ChatGPT) close their window and reopen through the new proxy. An account keeps its proxy from then on.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setPlan(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={busy || !plan.plan.length} onClick={() => void apply()}>
              {busy ? 'Applying…' : `Apply to ${plan.plan.length} account${plan.plan.length === 1 ? '' : 's'}`}
            </Button>
          </div>
        </div>
      )}
      {result && (
        <ul className="mt-3 space-y-1 text-[13px]">
          {result.map((r) => (
            <li key={r.text} className={r.ok ? 'text-success' : 'text-danger'}>
              {r.ok ? '✓ ' : '✕ '}
              <span className="break-words">{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
