'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AccountControls, refreshAccountControls } from './AccountControls';
import { OrderArrows, OrderSwitch, useOrdered } from './Pacing';
import { SigninProxyPicker } from './SigninProxy';
import { QuotaBar, readAgo } from './QuotaBar';
import { AccountRow, AccountRows, Details, ProviderCard } from './parts';
import { Badge, Button, Input, Notice, confirmDialog } from '@/components/ui';

interface Usage {
  fiveHour: { percent: number | null; resetsAt: number | null } | null;
  sevenDay: { percent: number | null; resetsAt: number | null } | null;
  status: 'allowed' | 'allowed_warning' | 'rejected' | null;
  at: number;
}

interface Account {
  slot: number;
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  /** Signed in to the same Claude account as this earlier slot. */
  sameAs: number | null;
  /** The plan's 5-hour and weekly windows (lib/claudeCode/usage.ts), when signed in and known. */
  usage: Usage | null;
  atLimit: boolean;
  /** Its proxy is down: the status shown is the last one known. */
  proxyError?: string | null;
}

interface Status {
  signedIn: boolean;
  login: 'idle' | 'waiting';
  loginSlot: number | null;
  accounts: Account[];
  /** The slot an added account gets, its account id, and the proxy its sign-in would go through. */
  nextSlot?: number | null;
  nextId?: string | null;
  nextProxy?: string | null;
}

const MAX = 5;
const label = (slot: number) => (slot > 1 ? `Claude #${slot}` : 'Claude');

/**
 * Claude · plan: sign in to Claude (Pro/Max) with Claude Code's own sign-in,
 * kept for this app — one account or several. The planner, prompt fixes,
 * Social analysis and QC then run on the plans instead of the API key, each
 * call on the least used account; one at its limit hands the call on.
 */
/**
 * `addRequest`: "New account › Claude · plan" — each new value starts adding
 * another account here (the first one signs in if none is yet).
 */
export function ClaudePlanAccount({ addRequest = 0, onCount }: { addRequest?: number; onCount?: (n: number) => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  // The account a sign-in was started for, while it waits.
  const [signing, setSigning] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState<number | null>(null);
  // "+ Add another": the new account's proxy is picked before it signs in.
  const [adding, setAdding] = useState(false);
  // The sign-in window opened here through the account's proxy (its name), not in this browser.
  const [openedVia, setOpenedVia] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (fresh = false, usageSlot: number | null = null) => {
    const q = [fresh ? 'fresh' : '', usageSlot ? `usage&slot=${usageSlot}` : ''].filter(Boolean).join('&');
    const res = await fetch(`/api/claude-plan${q ? `?${q}` : ''}`, { cache: 'no-store' }).catch(() => null);
    const j = res?.ok ? ((await res.json()) as Status) : null;
    if (j) setStatus(j);
    return j;
  }, []);

  useEffect(() => {
    let alive = true;
    void fetch('/api/claude-plan', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Status | null) => {
        if (alive && j) setStatus(j);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const post = (body: object) =>
    fetch('/api/claude-plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

  /** Sign in an account (slot), or a new one (no slot). */
  async function signIn(slot?: number) {
    setStarting(true);
    setError(null);
    setCode('');
    const res = await post(slot ? { action: 'login', slot } : { action: 'add' });
    const j = res ? await res.json().catch(() => ({})) : {};
    setStarting(false);
    if (!res?.ok || !j.url) {
      setError(j.error ?? 'Could not start the sign-in.');
      await load();
      return;
    }
    const target = j.slot as number;
    // Without a proxy Claude Code opens the sign-in in this computer's browser itself (the link is the fallback);
    // with one it was opened here, in a window going through the proxy.
    setSigning(target);
    setUrl(j.url);
    setOpenedVia(j.opened ? (j.proxyName as string) : null);
    setAdding(false);
    await load();
    if (timer.current) clearTimeout(timer.current);
    let until = 0;
    const tick = async () => {
      if (!until) until = Date.now() + 10 * 60_000;
      const s = await load(true);
      const done = s?.accounts.find((a) => a.slot === target)?.signedIn;
      if (done || Date.now() > until || s?.login === 'idle') {
        setSigning(null);
        setUrl(null);
        setOpenedVia(null);
        return;
      }
      timer.current = setTimeout(tick, 2500);
    };
    timer.current = setTimeout(tick, 2500);
  }

  async function sendCode() {
    if (!code.trim()) return;
    setError(null);
    const res = await post({ action: 'code', code });
    if (!res?.ok) setError(((await res?.json().catch(() => ({}))) as { error?: string })?.error ?? 'Could not send the code.');
  }

  async function signOut(a: Account) {
    const ok = await confirmDialog({
      title: `Sign out of ${a.email ?? label(a.slot)}?`,
      message: 'The app is signed out of this Claude account. Claude Code in VS Code stays signed in.',
      confirmLabel: 'Sign out',
      danger: true,
    });
    if (!ok) return;
    await post({ action: 'logout', slot: a.slot });
    await load(true);
    void refreshAccountControls();
  }

  async function remove(a: Account) {
    const ok = await confirmDialog({
      title: `Remove ${a.email ?? label(a.slot)}?`,
      message: 'It is signed out and taken off the list here. Your Claude account itself is not touched.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const res = await post({ action: 'remove', slot: a.slot });
    if (!res?.ok) setError(((await res?.json().catch(() => ({}))) as { error?: string })?.error ?? 'Could not remove the account.');
    await load(true);
    void refreshAccountControls();
  }

  // In the order calls try them (Manual order on the Pacing API; Auto keeps the least-used rule).
  const accounts = useOrdered('claude', status?.accounts ?? [], (a) => `claude:${a.slot}`);
  const ids = accounts.map((a) => `claude:${a.slot}`);
  const signedIn = accounts.filter((a) => a.signedIn && !a.sameAs);
  const several = accounts.length > 1;
  const canAdd = Boolean(status && (!accounts.length || accounts[0]?.signedIn) && accounts.length < MAX && !adding);
  const count = status ? status.accounts.length : null;
  useEffect(() => {
    if (count !== null) onCount?.(count);
  }, [count, onCount]);

  // Asked from "New account": a new account is added here (or the list is full; or the first
  // account is not signed in yet, which comes first) — handled while rendering, once per request.
  const [handled, setHandled] = useState(0);
  if (addRequest && addRequest !== handled && status) {
    setHandled(addRequest);
    const first = status.accounts[0];
    if (first && !first.signedIn) setError('Sign in the first Claude account below first; then add more.');
    else if (status.accounts.length >= MAX) setError(`${MAX} of ${MAX} Claude accounts already: remove one to add another.`);
    else setAdding(true);
  }
  useEffect(() => {
    if (addRequest) document.getElementById('account-claude-plan')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [addRequest]);

  // No Claude account (a fresh install): no card until one is added from "New account".
  if (status && !accounts.length && !adding && signing === null && !error) return null;

  return (
    <ProviderCard
      id="account-claude-plan"
      title="Claude · plan"
      badges={
        !status ? null : signedIn.length ? (
          <Badge tone="success">{signedIn.length > 1 ? `${signedIn.length} signed in` : 'Signed in'}</Badge>
        ) : (
          <Badge>Not signed in</Badge>
        )
      }
      description="Planner, prompt fixes, Social analysis, QC and the AI Copywriter on your Claude Pro / Max plan instead of the API key. When an account reaches its limit, calls move to the next signed-in account."
      footer={
        canAdd || several ? (
          <>
            {canAdd && (
              <>
                <Button size="sm" disabled={starting || signing !== null} onClick={() => setAdding(true)}>
                  {starting && signing === null ? 'Opening…' : 'Add account'}
                </Button>
                <span className="min-w-0 flex-1 basis-[200px] text-[13px] text-ink-3">Sign in with a different Claude account: calls then rotate over them.</span>
              </>
            )}
            {several && (
              <span className={canAdd ? '' : 'ml-auto'}>
                <OrderSwitch kind="claude" ids={ids} autoRule="Auto: the least used first" />
              </span>
            )}
          </>
        ) : null
      }
      details={
        <Details>
          <p>
            The sign-in is Claude Code&apos;s own, kept for this app — Claude Code in VS Code is not affected. Calls count against the plan&apos;s limits, shared
            with Claude Code and claude.ai.
          </p>
          {signedIn.length > 1 && <p>Several accounts: each call goes to the least used one, and moves on when one is at its limit.</p>}
          <p>
            A proxy set on an account carries every call of it, and its sign-in opens in a separate Chrome window going through it (pick the proxy before signing
            in). Without a proxy the sign-in opens in your own browser.
          </p>
        </Details>
      }
    >
      {error && (
        <div className="px-5 pb-4">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {!status ? (
        <p className="px-5 pb-4 text-body text-ink-3">Checking…</p>
      ) : (
        <AccountRows>
          {accounts.map((a) => {
            const waiting = signing === a.slot || status.loginSlot === a.slot;
            const name = a.email ?? label(a.slot);
            return (
              <AccountRow
                key={a.slot}
                name={several && a.email ? `${label(a.slot)} · ${a.email}` : name}
                nameTitle={name}
                extra={several ? <OrderArrows kind="claude" id={`claude:${a.slot}`} ids={ids} /> : null}
                badges={
                  a.signedIn ? (
                    <>
                      <Badge tone="success">Signed in</Badge>
                      {a.plan && <Badge>{a.plan}</Badge>}
                      {a.atLimit && <Badge tone="danger">At its limit</Badge>}
                    </>
                  ) : waiting ? (
                    <Badge tone="accent" pulse>
                      Signing in
                    </Badge>
                  ) : (
                    <Badge>Not signed in</Badge>
                  )
                }
                meta={!a.signedIn && !waiting && a.slot === 1 && !several ? 'The API key is used until you sign in.' : null}
                actions={
                  a.signedIn ? (
                    !a.sameAs && (
                      <Button
                        size="sm"
                        disabled={checking !== null}
                        onClick={async () => {
                          setChecking(a.slot);
                          await load(false, a.slot);
                          setChecking(null);
                        }}
                      >
                        {checking === a.slot ? 'Checking…' : 'Check usage'}
                      </Button>
                    )
                  ) : (
                    <Button size="sm" variant="primary" disabled={starting || waiting} onClick={() => void signIn(a.slot)}>
                      {waiting ? 'Signing in…' : 'Sign in'}
                    </Button>
                  )
                }
                menuLabel={`More for ${name}`}
                menu={[
                  a.signedIn && { label: 'Sign out', danger: true, onSelect: () => void signOut(a) },
                  // An added account can always go; any account not signed in (the first one too) can be taken off the list.
                  (a.slot > 1 || !a.signedIn) && { label: 'Remove', danger: true, onSelect: () => void remove(a) },
                ]}
              >
                {(a.proxyError || a.sameAs) && (
                  <div className="mt-3 space-y-2">
                    {a.proxyError && <Notice tone="danger">{a.proxyError}</Notice>}
                    {a.sameAs && (
                      <Notice tone="warn">
                        Same Claude account as {label(a.sameAs)}: it shares those limits and adds nothing. Sign out here and sign in to another account.
                      </Notice>
                    )}
                  </div>
                )}
                {waiting && url && (
                  <div className="mt-3 space-y-2 rounded-control border border-line bg-subtle p-3 text-[13.5px] text-ink-2">
                    <p>
                      {openedVia ? (
                        <>
                          The sign-in opened in a separate Chrome window going through {openedVia}: sign in there, it finishes by itself. If it ends on a page
                          with a code, paste it here.
                        </>
                      ) : (
                        <>
                          No tab opened, or it ends on a page with a code?{' '}
                          <a href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-ink underline underline-offset-2">
                            Open the sign-in
                          </a>{' '}
                          and paste the code here.
                        </>
                      )}
                    </p>
                    <div className="flex gap-2">
                      <Input controlSize="sm" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" className="min-w-0 flex-1" />
                      <Button size="sm" onClick={() => void sendCode()}>
                        Send
                      </Button>
                    </div>
                  </div>
                )}
                {a.signedIn && !a.sameAs && (
                  <div className="mt-3 space-y-1.5">
                    {a.usage ? (
                      <>
                        <QuotaBar label="5-hour" percent={a.usage.fiveHour?.percent ?? null} resetsAt={a.usage.fiveHour?.resetsAt ?? null} />
                        <QuotaBar label="Weekly" percent={a.usage.sevenDay?.percent ?? null} resetsAt={a.usage.sevenDay?.resetsAt ?? null} />
                        {a.atLimit && (
                          <p className="text-[13px] text-danger">
                            {signedIn.length > 1
                              ? 'At a limit: calls use the other Claude accounts until it resets.'
                              : 'At a limit: planning and the checks fail until it resets.'}
                          </p>
                        )}
                        <p className="text-caption text-ink-3">{readAgo(a.usage.at)} · shared with Claude Code and claude.ai</p>
                      </>
                    ) : (
                      <p className="text-[13px] text-ink-3">Usage not read yet: press Check usage, or it is noted with the next call.</p>
                    )}
                  </div>
                )}
                <AccountControls id={`claude:${a.slot}`} onNote={() => void load()} />
              </AccountRow>
            );
          })}
        </AccountRows>
      )}
      {adding && status?.nextSlot && status.nextId && (
        <div className="border-t border-line pt-4">
          <SigninProxyPicker
            accountId={status.nextId}
            label={`New Claude account (#${status.nextSlot})`}
            busy={starting}
            onSignIn={() => void signIn()}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
    </ProviderCard>
  );
}
