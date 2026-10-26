'use client';

import { useState } from 'react';
import { accountService } from '@/lib/accounts/service';
import { Button, Notice, Select } from '@/components/ui';
import { refreshAccountControls, useAccountControls } from './AccountControls';

/**
 * Before "+ Add another …" signs in: the proxy the new account will use,
 * picked first so the sign-in already goes through it (the same IP signs in
 * as later works). A proxy another account of the same kind uses is greyed
 * out — the server refuses it too. Then "Sign in".
 */
export function SigninProxyPicker({
  accountId,
  label,
  busy,
  onSignIn,
  onCancel,
}: {
  accountId: string;
  label: string;
  busy: boolean;
  onSignIn: () => void;
  onCancel: () => void;
}) {
  const { proxies, assign, users } = useAccountControls();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kind = accountService(accountId);
  const current = assign[accountId] ?? '';
  const takenBy = (pid: string) => Object.entries(assign).find(([other, p]) => p === pid && other !== accountId && users[other]?.service === kind)?.[0];

  async function pick(proxyId: string) {
    setSaving(true);
    setError(null);
    const res = await fetch('/api/accounts/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: accountId, action: 'proxy', proxyId: proxyId || null }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setSaving(false);
    if (!res?.ok) setError(j.error ?? 'Could not set the proxy.');
    await refreshAccountControls();
  }

  const name = proxies.find((p) => p.id === current)?.name;
  return (
    <div className="mx-5 mb-4 space-y-3 rounded-control border border-line bg-subtle p-4">
      <p className="text-body font-medium text-ink">{label}</p>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-[13.5px] text-ink-2">
        Proxy for this account
        <Select
          controlSize="sm"
          disabled={saving || busy}
          value={current}
          title={name ?? 'None (this computer)'}
          onChange={(e) => void pick(e.target.value)}
          className="w-[260px] min-w-0 max-w-full truncate"
        >
          <option value="">None (this computer)</option>
          {proxies.map((p) => {
            const other = takenBy(p.id);
            return (
              <option key={p.id} value={p.id} disabled={Boolean(other)}>
                {p.name}
                {p.check?.ip ? ` · ${p.check.ip}` : ''}
                {p.check && !p.check.ok ? ' · not working' : ''}
                {other ? ` · used by ${users[other]?.label ?? 'another account'}` : ''}
              </option>
            );
          })}
        </Select>
      </label>
      <p className="text-[13px] text-ink-3">
        {name
          ? `The sign-in opens in a separate Chrome window going through ${name}, so it comes from the same IP as the account's work.`
          : 'No proxy: the sign-in opens in your own browser, from this computer’s IP.'}
      </p>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={saving || busy} onClick={onSignIn}>
          {busy ? 'Waiting for the sign-in…' : 'Sign in'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
