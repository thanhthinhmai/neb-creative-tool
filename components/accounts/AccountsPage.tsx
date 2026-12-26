'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Notice, PageHeader, PageShell, PageTabs, confirmDialog, toast } from '@/components/ui';
import { ClaudePlanAccount } from './ClaudePlanAccount';
import { CodexAccount } from './CodexAccount';
import { ApiKeysSection, type KeyProvider } from './ApiKeys';
import { NewAccountDialog, type PlanChoice } from './NewAccount';
import { AccountControls } from './AccountControls';
import { OrderArrows, OrderSwitch, useOrderSorter } from './Pacing';
import { AccountsSummary } from './Summary';
import { AccountRow, AccountRows, Details, ProviderCard, Waiting } from './parts';

interface Account {
  /** The account: "flow", or "flow-2"… for the next accounts of a service. */
  service: string;
  /** The service it belongs to. */
  kind: string;
  /** 1 for a service's first account. */
  slot: number;
  name: string;
  running: boolean;
  signedIn: boolean;
  email: string | null;
  plan?: string | null;
  url: string | null;
  profile: string;
  checkedAt: number;
  error?: string;
  /** Browser closed: signed in at the last check (the login is kept in the profile). */
  remembered?: boolean | null;
  /** Flow: the plan's credits and the AI credits used after them, at the last read. */
  credits?: { plan: number | null; extra: number | null; resets?: string | null; at: number } | null;
  /** What the service waits on from the account holder. */
  blocked?: { message: string; at: number; needsYou?: boolean } | null;
  /** A job is using the browser now; the rest is from the last check. */
  busy?: boolean;
  /** Signed in to the same account as another slot of the service. */
  sameAs?: string | null;
}

/** Services whose jobs rotate over several accounts (lib/browser/flow.ts run): an account can be added. */
const ROTATES = new Set(['flow', 'chatgpt', 'meta', 'grok']);

/** Each browser kind's card: name, what it is for, and the longer how-it-works text. */
const KINDS: Record<string, { title: string; uses: string; signIn: string }> = {
  flow: {
    title: 'Google Flow',
    uses: 'Veo 3.1 video and Nano Banana Pro images on your Google AI plan.',
    signIn: 'Google',
  },
  chatgpt: {
    title: 'ChatGPT · browser',
    uses: 'ChatGPT images in a Chrome window on your ChatGPT plan.',
    signIn: 'ChatGPT',
  },
  meta: {
    title: 'Muse (Meta)',
    uses: 'Muse, Meta’s AI agent at muse.ai, on your Meta account (phone number or email; a Facebook or Instagram login works). Signed in and kept ready: no job uses it yet.',
    signIn: 'Meta',
  },
  grok: {
    title: 'Grok · browser',
    uses: 'Grok Imagine video clips in a Chrome window on your Grok / X account (pick "Grok · browser" as a run’s video model).',
    signIn: 'Grok',
  },
};

/** How long to keep checking after Connect, waiting for the sign-in. */
const WAIT_FOR_SIGN_IN_MS = 5 * 60 * 1000;

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  const next = { ...map };
  delete next[key];
  return next;
}

/** The two tabs: accounts on a monthly plan (signed in), and API keys (billed per use). */
export type AccountsTab = 'plans' | 'keys';

export function AccountsPage({ initialTab = 'plans' }: { initialTab?: AccountsTab }) {
  const [tab, setTab] = useState<AccountsTab>(initialTab);
  const pickTab = (t: AccountsTab) => {
    setTab(t);
    window.history.replaceState(null, '', t === 'keys' ? '/accounts?tab=keys' : '/accounts');
  };
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [waiting, setWaiting] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // "New account": open, or opened straight on one API key (Replace).
  const [adding, setAdding] = useState<{ key: KeyProvider | null; only?: 'keys' } | null>(null);
  // "New account › ChatGPT · direct / Claude · plan": a new value asks that card to add an account.
  const [addRequest, setAddRequest] = useState<{ codex: number; claude: number }>({ codex: 0, claude: 0 });
  const requestAdd = (kind: 'codex' | 'claude') => {
    pickTab('plans');
    setAddRequest((r) => ({ ...r, [kind]: r[kind] + 1 }));
  };
  const [keysVersion, setKeysVersion] = useState(0);
  // How many accounts the ChatGPT · direct and Claude · plan cards hold (null until they have read it): none anywhere shows the empty state.
  const [codexCount, setCodexCount] = useState<number | null>(null);
  const [claudeCount, setClaudeCount] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/accounts', { cache: 'no-store' })
      .then((res) => res.json())
      .then((j) => {
        if (!alive) return;
        if (j?.accounts) setAccounts(j.accounts);
        else setError('Could not read the accounts.');
      })
      .catch(() => alive && setError('Could not read the accounts.'));
    const t = timers.current;
    return () => {
      alive = false;
      Object.values(t).forEach(clearTimeout);
    };
  }, []);

  const closeAdding = useCallback(() => setAdding(null), []);

  const replace = (a: Account) => setAccounts((list) => (list ?? []).map((x) => (x.service === a.service ? a : x)));

  /** "Add account" in a kind's card footer (the kind is on the button). */
  function onAddClick(e: React.MouseEvent<HTMLButtonElement>) {
    const kind = e.currentTarget.dataset.kind;
    if (kind) void addAccount(kind);
  }

  /** Another account of a service: added to the list and opened on its sign-in page. */
  async function addAccount(kind: string) {
    setError(null);
    setBusy((b) => ({ ...b, [`add-${kind}`]: 'add' }));
    const res = await fetch(`/api/accounts/${kind}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'add' }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy((b) => without(b, `add-${kind}`));
    if (!res?.ok || !j.account) {
      setError(j.error ?? 'Could not add the account.');
      return;
    }
    setAccounts((list) => [...(list ?? []), j.account]);
    if (!j.account.signedIn) watch(j.account.service);
  }

  async function removeAccount(a: Account) {
    const ok = await confirmDialog({
      title: `Remove ${a.name}?`,
      message: 'It is taken off the list. Its browser profile stays on this computer, so adding it again finds the login.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setError(null);
    await fetch(`/api/accounts/${a.service}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'close' }),
    }).catch(() => null);
    const res = await fetch(`/api/accounts/${a.service}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'remove' }),
    }).catch(() => null);
    if (!res?.ok) {
      setError(((await res?.json().catch(() => ({}))) as { error?: string })?.error ?? 'Could not remove the account.');
      return;
    }
    stopWatching(a.service);
    setAccounts((list) => (list ?? []).filter((x) => x.service !== a.service));
  }

  async function act(service: string, action: 'connect' | 'show' | 'check' | 'close' | 'disconnect') {
    setError(null);
    setBusy((b) => ({ ...b, [service]: action }));
    const res = await fetch(`/api/accounts/${service}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy((b) => without(b, service));
    if (!res?.ok) {
      setError(j.error ?? `Could not ${action}.`);
      return;
    }
    replace(j.account);
    if (action === 'connect' && !j.account.signedIn) watch(service);
    if (action !== 'connect') stopWatching(service);
  }

  async function signOut(a: Account) {
    const ok = await confirmDialog({
      title: `Sign out of ${a.name}?`,
      message: 'The tool’s browser for this account is signed out. Sign in again with Connect.',
      confirmLabel: 'Sign out',
      danger: true,
    });
    if (ok) void act(a.service, 'disconnect');
  }

  function stopWatching(service: string) {
    clearTimeout(timers.current[service]);
    setWaiting((w) => without(w, service));
  }

  /** After Connect: re-check every few seconds until signed in, or give up. */
  function watch(service: string) {
    setWaiting((w) => ({ ...w, [service]: true }));
    let until = 0;
    const tick = async () => {
      if (!until) until = Date.now() + WAIT_FOR_SIGN_IN_MS;
      const res = await fetch(`/api/accounts/${service}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'check' }),
      }).catch(() => null);
      const j = res ? await res.json().catch(() => null) : null;
      if (j?.account) replace(j.account);
      if (j?.account?.signedIn || Date.now() > until) {
        stopWatching(service);
        return;
      }
      timers.current[service] = setTimeout(tick, 5000);
    };
    timers.current[service] = setTimeout(tick, 5000);
  }

  /** A browser service in the picker: how many are connected, and the one not signed in yet (opened instead of adding another). */
  function browserState(kind: string) {
    const list = (accounts ?? []).filter((a) => a.kind === kind);
    const unused = list.find((a) => !a.signedIn && !a.remembered)?.service ?? null;
    const used = list.length - (unused ? 1 : 0);
    return {
      unused,
      status: !unused && list.length >= 5 ? '5 of 5 added' : null,
      badge: used ? `${used} connected · add another` : null,
    };
  }
  const flowState = browserState('flow');
  const chatgptState = browserState('chatgpt');
  const metaState = browserState('meta');
  const grokState = browserState('grok');

  const plans: PlanChoice[] = [
    {
      id: 'flow',
      name: 'Google Flow',
      detail: 'Veo video and Nano Banana images on your Google AI plan. Add several: jobs rotate over them.',
      status: flowState.status,
      badge: flowState.badge,
      run: () => {
        pickTab('plans');
        if (flowState.unused) void act(flowState.unused, 'connect');
        else void addAccount('flow');
      },
    },
    {
      id: 'chatgpt',
      name: 'ChatGPT · browser',
      detail: 'ChatGPT images in a Chrome window on your ChatGPT plan. Add several: an account at its image limit passes the image on.',
      status: chatgptState.status,
      badge: chatgptState.badge,
      run: () => {
        pickTab('plans');
        if (chatgptState.unused) void act(chatgptState.unused, 'connect');
        else void addAccount('chatgpt');
      },
    },
    {
      id: 'meta',
      name: 'Muse (Meta)',
      detail: 'Muse at muse.ai on your Meta account, in a Chrome window. Sign in now; generating with it comes next.',
      status: metaState.status,
      badge: metaState.badge,
      run: () => {
        pickTab('plans');
        if (metaState.unused) void act(metaState.unused, 'connect');
        else void addAccount('meta');
      },
    },
    {
      id: 'grok',
      name: 'Grok · browser',
      detail: 'Grok Imagine video in a Chrome window on your Grok / X account. Add several: jobs rotate over them.',
      status: grokState.status,
      badge: grokState.badge,
      run: () => {
        pickTab('plans');
        if (grokState.unused) void act(grokState.unused, 'connect');
        else void addAccount('grok');
      },
    },
    {
      id: 'codex',
      name: 'ChatGPT · direct',
      detail: 'ChatGPT images without a browser, several at a time. Add several: images go to the least used.',
      run: () => requestAdd('codex'),
    },
    {
      id: 'claude',
      name: 'Claude · plan',
      detail: 'Planner, analysis, QC and copy on your Claude Pro / Max plan. Add several: calls move on when one is at its limit.',
      run: () => requestAdd('claude'),
    },
  ];

  // Each kind's cards in the order its accounts are tried (Manual order on the Pacing API; Auto keeps the list as it is).
  const browserId = (a: Account) => `browser:${a.service}`;
  // Every kind (Flow, ChatGPT, Meta, Grok…) is sorted, so a move shows on the cards at once.
  const ordered = useOrderSorter();
  const all = accounts ?? [];
  // Only the kinds that have an account (a fresh install has none), Flow and ChatGPT first.
  const kindsShown = [...new Set(['flow', 'chatgpt', ...all.map((a) => a.kind)])];
  const groups: { kind: string; list: Account[] }[] = kindsShown
    .map((kind) => ({
      kind,
      list: ordered(
        `browser:${kind}`,
        all.filter((a) => a.kind === kind),
        browserId,
      ),
    }))
    .filter((g) => g.list.length);
  const AUTO_RULE: Record<string, string> = { flow: 'Auto: most credits left first', chatgpt: 'Auto: in the order they were added', meta: 'Auto: in the order they were added', grok: 'Auto: in the order they were added' };

  function row(a: Account, ids: string[]) {
    const doing = busy[a.service];
    const isWaiting = Boolean(waiting[a.service]);
    const state = a.signedIn ? 'connected' : a.running ? 'signed-out' : a.remembered ? 'closed-signed-in' : 'closed';
    const who = [a.email, a.plan].filter(Boolean).join(' · ');
    return (
      <AccountRow
        key={a.service}
        name={a.name}
        nameTitle={a.name}
        extra={<OrderArrows kind={`browser:${a.kind}`} id={browserId(a)} ids={ids} />}
        menuLabel={`More for ${a.name}`}
        badges={
          state === 'connected' ? (
            <Badge tone="success">Signed in</Badge>
          ) : state === 'closed-signed-in' ? (
            <>
              <Badge tone="success">Signed in</Badge>
              <Badge title="The login is kept: the window opens by itself when a job needs it">Window closed</Badge>
            </>
          ) : state === 'signed-out' ? (
            <Badge tone="warn">Not signed in</Badge>
          ) : (
            <Badge>Not connected</Badge>
          )
        }
        meta={
          <>
            {who && (
              <span className="block truncate" title={who}>
                {who}
              </span>
            )}
            {a.slot > 1 && !who && <span className="block">Jobs rotate over every {KINDS[a.kind]?.title ?? a.name} account.</span>}
            {state === 'closed' && !isWaiting && <span className="block">Browser closed. If you signed in before, Connect reopens it signed in.</span>}
            {a.credits && (
              <span className="block text-ink-2">
                Credits: {a.credits.plan ?? '?'} Flow · {a.credits.extra ?? '?'} AI
                {a.credits.resets && <span> · {a.credits.resets}</span>}
                <span className="text-ink-3"> · read {new Date(a.credits.at).toLocaleString()}</span>
              </span>
            )}
          </>
        }
        actions={
          state === 'closed-signed-in' ? (
            <Button size="sm" disabled={Boolean(doing)} onClick={() => void act(a.service, 'connect')} title="Open this account's Chrome window (it stays signed in)">
              {doing === 'connect' ? 'Opening…' : 'Open window'}
            </Button>
          ) : a.running && a.blocked?.needsYou ? (
            <Button size="sm" variant="primary" disabled={Boolean(doing)} onClick={() => void act(a.service, 'show')} title="Its Chrome window waits for your answer">
              {doing === 'show' ? 'Opening…' : 'Open window'}
            </Button>
          ) : !a.signedIn ? (
            <Button size="sm" variant="primary" disabled={Boolean(doing)} onClick={() => void act(a.service, 'connect')}>
              {doing === 'connect' ? 'Opening…' : 'Connect'}
            </Button>
          ) : (
            <Button size="sm" disabled={Boolean(doing)} onClick={() => void act(a.service, 'check')}>
              {doing === 'check' ? 'Checking…' : 'Check'}
            </Button>
          )
        }
        menu={[
          !a.signedIn && { label: doing === 'check' ? 'Checking…' : 'Check now', disabled: Boolean(doing), onSelect: () => void act(a.service, 'check') },
          a.running && a.signedIn && !a.blocked?.needsYou && { label: doing === 'show' ? 'Opening…' : 'Open window', disabled: Boolean(doing), onSelect: () => void act(a.service, 'show') },
          a.running && { label: doing === 'close' ? 'Closing…' : 'Close browser', disabled: Boolean(doing), onSelect: () => void act(a.service, 'close') },
          // Signed in with the window closed ("Window closed") can sign out too: the window opens for it and closes again.
          'divider',
          (a.signedIn || a.remembered) && { label: doing === 'disconnect' ? 'Signing out…' : 'Sign out', danger: true, disabled: Boolean(doing), onSelect: () => void signOut(a) },
          // Added accounts can always go; the first one once it holds no sign-in (Sign out first).
          (a.slot > 1 || (!a.signedIn && !a.remembered)) && { label: 'Remove', danger: true, disabled: Boolean(doing), onSelect: () => void removeAccount(a) },
        ]}
      >
        {isWaiting && <Waiting>Waiting for you to sign in in the Chrome window that just opened…</Waiting>}
        {(a.sameAs || a.error || a.busy || a.blocked) && (
          <div className="mt-3 space-y-2">
            {a.sameAs && (
              <Notice tone="warn">
                Signed in to the same account as {a.sameAs}: two windows on one account share its credits and add nothing. Sign out here and sign in to another
                account.
              </Notice>
            )}
            {a.error && <Notice tone="danger">{a.error}</Notice>}
            {a.blocked && <Notice tone="danger">{a.blocked.message}</Notice>}
            {a.busy && <Notice tone="warn">A job is using this browser right now — the status is from the last check.</Notice>}
          </div>
        )}
        <AccountControls id={browserId(a)} />
        <Details summary="Browser profile" className="mt-2">
          <p className="font-mono text-caption break-all text-ink-3">{a.profile}</p>
          <p>Its own Chrome profile on this computer: the login stays here, no password is stored by the app.</p>
        </Details>
      </AccountRow>
    );
  }

  return (
    <PageShell width="narrow">
      <PageHeader
        eyebrow="Owner"
        title="Accounts"
        description={
          <>
            The AI accounts the tool generates with. Proxies, pacing, notices and backup are in{' '}
            <Link href="/settings" className="text-ink-2 underline underline-offset-2 hover:text-ink">
              Settings
            </Link>
            .
          </>
        }
        actions={
          <Button variant="primary" onClick={() => setAdding({ key: null })}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M12 5v14M5 12h14" />
            </svg>
            New account
          </Button>
        }
      />
      <AccountsSummary />
      <PageTabs
        className="mb-5"
        tabs={[
          { id: 'plans', label: 'Plans' },
          { id: 'keys', label: 'API keys' },
        ]}
        value={tab}
        onChange={pickTab}
      />
      {error && (
        <Notice tone="danger" className="mb-4">
          {error}
        </Notice>
      )}

      {tab === 'plans' && (
        <div className="space-y-4">
          {!accounts ? (
            <p className="text-body text-ink-3">Checking accounts…</p>
          ) : (
            groups.map(({ kind, list }) => {
              const ids = list.map(browserId);
              const k = KINDS[kind];
              const signedIn = list.filter((a) => a.signedIn || a.remembered).length;
              return (
                <ProviderCard
                  key={kind}
                  title={k?.title ?? list[0].name.replace(/ #\d+$/, '')}
                  badges={list.length > 1 ? <Badge>{`${signedIn} of ${list.length} signed in`}</Badge> : null}
                  description={k?.uses}
                  footer={
                    ROTATES.has(kind) ? (
                      <>
                        <Button size="sm" data-kind={kind} disabled={Boolean(busy[`add-${kind}`])} onClick={onAddClick}>
                          {busy[`add-${kind}`] ? 'Opening…' : 'Add account'}
                        </Button>
                        <span className="min-w-0 flex-1 basis-[200px] text-[13px] text-ink-3">
                          Opens a new Chrome window: sign in with a different {k?.signIn ?? ''} account.
                        </span>
                        <OrderSwitch kind={`browser:${kind}`} ids={ids} autoRule={AUTO_RULE[kind] ?? 'Auto'} />
                      </>
                    ) : null
                  }
                  details={
                    <Details>
                      <p>
                        Each account runs in its own Chrome window with its own profile. You sign in there yourself — no password is stored here — and the worker
                        uses that window, one job at a time.
                      </p>
                      <p>With several accounts, each job takes a free one and moves on when one runs out or waits on a notice.</p>
                      <p>Pick it as a run’s image or video model, or make it the default under Settings › General.</p>
                    </Details>
                  }
                >
                  <AccountRows>{list.map((a) => row(a, ids))}</AccountRows>
                </ProviderCard>
              );
            })
          )}
          {accounts && !groups.length && codexCount === 0 && claudeCount === 0 && (
            <div className="rounded-card border border-dashed border-line px-5 py-10 text-center">
              <p className="text-body font-medium text-ink">No accounts yet</p>
              <p className="mt-1 text-[13.5px] text-ink-3">Sign in to Google Flow, ChatGPT, Claude or Grok to generate on your own plans.</p>
              <Button variant="primary" size="sm" className="mt-4" onClick={() => setAdding({ key: null })}>
                New account
              </Button>
            </div>
          )}
          <CodexAccount addRequest={addRequest.codex} onCount={setCodexCount} />
          <ClaudePlanAccount addRequest={addRequest.claude} onCount={setClaudeCount} />
        </div>
      )}
      {tab === 'keys' && <ApiKeysSection version={keysVersion} onAdd={(p) => setAdding({ key: p })} onNew={() => setAdding({ key: null, only: 'keys' })} />}
      {adding && (
        <NewAccountDialog
          plans={plans}
          initialKey={adding.key}
          only={adding.only ?? null}
          onClose={closeAdding}
          onKeySaved={(note) => {
            toast(note, { tone: 'success' });
            setKeysVersion((v) => v + 1);
            pickTab('keys');
          }}
        />
      )}
    </PageShell>
  );
}
