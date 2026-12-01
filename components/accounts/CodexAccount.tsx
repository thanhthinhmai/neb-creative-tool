'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { QuotaBar, readAgo } from './QuotaBar';
import { AccountControls } from './AccountControls';
import { OrderArrows, OrderSwitch, useOrdered } from './Pacing';
import { SigninProxyPicker } from './SigninProxy';
import { AccountRow, AccountRows, Details, ProviderCard, Waiting } from './parts';
import { Badge, Button, Notice, confirmDialog } from '@/components/ui';

interface Usage {
  primary: { percent: number; windowSeconds: number | null; resetsAt: number | null } | null;
  secondary: { percent: number; windowSeconds: number | null; resetsAt: number | null } | null;
  limitReached: boolean;
  at: number;
}

interface Status {
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  expiresAt: number | null;
  login: 'idle' | 'waiting';
  /** Which account a waiting sign-in is for. */
  loginSlot?: number | null;
  /** Every signed-in account (lib/codex/usage.ts), when signed in. */
  accounts?: { slot: number; email: string | null; plan: string | null; usage: Usage | null; atLimit: boolean }[];
  max?: number;
  /** The slot an added account signs in to, its account id, and the proxy that sign-in would go through. */
  nextSlot?: number | null;
  nextId?: string | null;
  nextProxy?: string | null;
}

/** "Weekly" for a 7-day window, "5-hour" for 5 hours… */
function windowName(seconds: number | null): string {
  if (!seconds) return 'Limit';
  if (seconds % 86_400 === 0) return seconds === 604_800 ? 'Weekly' : `${seconds / 86_400}-day`;
  return `${Math.round(seconds / 3600)}-hour`;
}

/**
 * ChatGPT · direct: sign in to ChatGPT the way the Codex CLI does, and keep the
 * tokens in this app. Images are then asked of ChatGPT directly — no browser
 * window, nothing kept in the account's chats — several at a time. Several
 * ChatGPT accounts can be signed in: each image goes to the least used one,
 * and moves on when one is at its limit or signed out.
 */
/**
 * `addRequest`: "New account › ChatGPT · direct" — each new value starts adding
 * another account here (its proxy picker, then the sign-in).
 */
export function CodexAccount({ addRequest = 0, onCount }: { addRequest?: number; onCount?: (n: number) => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  /** The sign-in waiting: 'new' for an added account, else the slot signed in again. */
  const [signing, setSigning] = useState<number | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "+ Add another": the new account's proxy is picked before it signs in.
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async (usage = false) => {
    const res = await fetch(usage ? '/api/codex?usage' : '/api/codex', { cache: 'no-store' }).catch(() => null);
    const j = res?.ok ? ((await res.json()) as Status) : null;
    if (j) setStatus(j);
    return j;
  }, []);

  useEffect(() => {
    let alive = true;
    void fetch('/api/codex', { cache: 'no-store' })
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

  /** Sign in: a new account (no slot) or one signed out again. */
  async function signIn(slot?: number) {
    setSigning(slot ?? 'new');
    setError(null);
    const before = status?.accounts?.length ?? 0;
    const res = await fetch('/api/codex', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'login', ...(slot ? { slot } : {}) }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok || !j.url) {
      setError(j.error ?? 'Could not start the sign-in.');
      setSigning(null);
      return;
    }
    // Opened here through the account's proxy: not again in this browser (that would be this computer's IP).
    if (j.opened) setOpened(`The sign-in opened in a separate Chrome window going through ${j.proxyName}. Sign in there.`);
    else {
      setOpened(null);
      window.open(j.url, '_blank', 'noopener');
    }
    // Follow the sign-in until the account arrives, the sign-in ends (refused as a duplicate, given up), or ten minutes pass.
    const until = Date.now() + 10 * 60_000;
    const tick = async () => {
      const s = await load();
      const arrived = (s?.accounts?.length ?? 0) > before;
      if (arrived || Date.now() > until || s?.login === 'idle') {
        if (arrived) {
          setAdding(false);
          setOpened(null);
        }
        if (!arrived && s?.login === 'idle') setError('No new account was added (the sign-in was closed, or that ChatGPT account is already here).');
        setSigning(null);
        return;
      }
      timer.current = setTimeout(tick, 2500);
    };
    timer.current = setTimeout(tick, 2500);
  }

  async function signOut(slot: number, email: string | null, several: boolean) {
    const ok = await confirmDialog({
      title: several ? `Remove ${email ?? 'this ChatGPT account'}?` : 'Sign out of ChatGPT · direct?',
      message: `The app forgets the ChatGPT sign-in${email ? ` of ${email}` : ''}. Your ChatGPT account itself is not touched.`,
      confirmLabel: several ? 'Remove' : 'Sign out',
      danger: true,
    });
    if (!ok) return;
    await fetch('/api/codex', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'logout', slot }) }).catch(
      () => null,
    );
    await load();
  }

  // In the order images try them (Manual order on the Pacing API; Auto keeps the least-used rule).
  const accounts = useOrdered('codex', status?.accounts ?? [], (a) => `codex:${a.slot}`);

  // Asked from "New account": open the add panel here (or say the list is full) — handled
  // while rendering, once per request, as soon as the status is known.
  const [handled, setHandled] = useState(0);
  if (addRequest && addRequest !== handled && status) {
    setHandled(addRequest);
    const full = status.max ?? 5;
    if ((status.accounts?.length ?? 0) >= full) setError(`${full} of ${full} ChatGPT · direct accounts already: remove one to add another.`);
    else setAdding(true);
  }
  useEffect(() => {
    if (addRequest) document.getElementById('account-codex')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [addRequest]);
  const ids = accounts.map((a) => `codex:${a.slot}`);
  const max = status?.max ?? 5;
  const count = status ? (status.accounts?.length ?? 0) : null;
  useEffect(() => {
    if (count !== null) onCount?.(count);
  }, [count, onCount]);

  // No ChatGPT · direct account (a fresh install): no card until one is added from "New account".
  if (status && !accounts.length && !adding && !signing && !error) return null;

  return (
    <ProviderCard
      id="account-codex"
      title="ChatGPT · direct"
      badges={
        !status ? null : accounts.length ? (
          <Badge tone="success">{accounts.length > 1 ? `${accounts.length} signed in` : 'Signed in'}</Badge>
        ) : signing ? (
          <Badge tone="accent" pulse>
            Signing in
          </Badge>
        ) : (
          <Badge>Not signed in</Badge>
        )
      }
      description="ChatGPT images without a browser window, several at a time. Pick “ChatGPT Images · direct” as a run’s image model."
      actions={
        accounts.length ? (
          <Button
            size="sm"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              await load(true);
              setChecking(false);
            }}
          >
            {checking ? 'Checking…' : 'Check usage'}
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!status || Boolean(signing) || adding} onClick={() => setAdding(true)}>
            {signing ? 'Signing in…' : 'Sign in'}
          </Button>
        )
      }
      footer={
        accounts.length > 0 && !adding ? (
          <>
            <Button size="sm" disabled={Boolean(signing) || accounts.length >= max} onClick={() => setAdding(true)}>
              {signing === 'new' ? 'Waiting for the sign-in…' : accounts.length >= max ? `${max} of ${max} accounts` : 'Add account'}
            </Button>
            <span className="min-w-0 flex-1 basis-[200px] text-[13px] text-ink-3">
              {signing === 'new'
                ? 'Sign in in the tab that opened, with a different ChatGPT account (sign out of the current one there first).'
                : 'Opens the ChatGPT sign-in: use a different ChatGPT account.'}
            </span>
            <OrderSwitch kind="codex" ids={ids} autoRule="Auto: the least used first" />
          </>
        ) : null
      }
      details={
        <Details>
          <p>
            You sign in once here (the same sign-in the Codex CLI uses) and the app keeps it. Nothing is kept in your ChatGPT chats or image library. With several
            accounts, each image goes to the least used one.
          </p>
          <p>
            An account with a proxy signs in in a separate Chrome window going through it, and its images, usage and token refreshes go through it too. Without a
            proxy the sign-in opens in your own browser.
          </p>
        </Details>
      }
    >
      {(error || opened || (!accounts.length && signing)) && (
        <div className="space-y-2 px-5 pb-4">
          {!accounts.length && signing && <Waiting>Waiting for you to sign in in the tab that opened…</Waiting>}
          {error && <Notice tone="danger">{error}</Notice>}
          {opened && <Notice tone="info">{opened}</Notice>}
        </div>
      )}
      {accounts.length > 0 && (
        <AccountRows>
          {accounts.map((a, i) => {
            const name = a.email ?? `ChatGPT #${a.slot}`;
            return (
              <AccountRow
                key={a.slot}
                name={accounts.length > 1 ? `#${i + 1} · ${name}` : name}
                nameTitle={name}
                extra={<OrderArrows kind="codex" id={`codex:${a.slot}`} ids={ids} rank={false} />}
                badges={
                  <>
                    <Badge tone="success">Signed in</Badge>
                    {a.plan && <Badge>{a.plan}</Badge>}
                    {a.atLimit && <Badge tone="danger">At its limit</Badge>}
                  </>
                }
                menuLabel={`More for ${name}`}
                menu={[
                  {
                    label: accounts.length > 1 ? 'Remove' : 'Sign out',
                    danger: true,
                    onSelect: () => void signOut(a.slot, a.email, accounts.length > 1),
                  },
                ]}
              >
                {a.usage && (
                  <div className="mt-3 space-y-1.5">
                    {[a.usage.primary, a.usage.secondary].map(
                      (w, k) => w && <QuotaBar key={k} label={windowName(w.windowSeconds)} percent={w.percent} resetsAt={w.resetsAt} />,
                    )}
                    {a.atLimit && (
                      <p className="text-[13px] text-danger">
                        At the limit:{' '}
                        {accounts.length > 1 ? 'images go to the other accounts until it resets.' : 'images through this account fail until it resets.'}
                      </p>
                    )}
                    <p className="text-caption text-ink-3">{readAgo(a.usage.at)}</p>
                  </div>
                )}
                <AccountControls id={`codex:${a.slot}`} />
              </AccountRow>
            );
          })}
        </AccountRows>
      )}
      {adding && status?.nextSlot && status.nextId && (
        <div className={accounts.length ? 'border-t border-line pt-4' : ''}>
          <SigninProxyPicker
            accountId={status.nextId}
            label={`New ChatGPT account (#${status.nextSlot})`}
            busy={signing === status.nextSlot}
            onSignIn={() => void signIn(status.nextSlot!)}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
    </ProviderCard>
  );
}
