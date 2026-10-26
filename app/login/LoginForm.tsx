'use client';

import { useState } from 'react';
import { Button, Field, Input, Notice } from '@/components/ui';

/** Only a path on this site: never send someone to another site after signing in. */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login') ? next : '/';
}

/**
 * Sign in — or, on the very first visit (no user yet), make the owner account.
 */
export function LoginForm({ setup, next }: { setup: boolean; next: string | null }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (setup && password !== password2) {
      setError('The two passwords differ.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await fetch(setup ? '/api/auth/setup' : '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setBusy(false);
      setError(j.error ?? 'Could not sign in.');
      return;
    }
    // A full load: the menu and the pages read the new session.
    window.location.href = safeNext(next);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <Field label="User name">
        <Input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} className="h-11" />
      </Field>
      <Field label="Password" hint={setup ? 'At least 10 characters.' : undefined}>
        <Input
          type="password"
          autoComplete={setup ? 'new-password' : 'current-password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="h-11"
        />
      </Field>
      {setup && (
        <Field label="Password again" hint="User name: 3–32 letters, digits, dot, dash or underscore.">
          <Input type="password" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} className="h-11" />
        </Field>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !username.trim() || !password || (setup && !password2)}>
        {busy ? (setup ? 'Creating…' : 'Signing in…') : setup ? 'Create the owner account' : 'Sign in'}
      </Button>
    </form>
  );
}
