'use client';

import { useState } from 'react';
import { Button, Card, Field, Input, Notice, PageHeader, PageShell, toast } from '@/components/ui';

/** Change your own password. Your other browsers are signed out; this one stays. */
export default function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== next2) return setError('The two new passwords differ.');
    setBusy(true);
    setError(null);
    const res = await fetch('/api/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ current, next }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return setError(j.error ?? 'Could not change the password.');
    setCurrent('');
    setNext('');
    setNext2('');
    toast.success('Password changed. Your other browsers were signed out.');
  }

  const short = next.length > 0 && next.length < 10;
  return (
    <PageShell width="narrow">
      <PageHeader eyebrow="Your account" title="Change password" description="Your other browsers are signed out; this one stays signed in." />
      <Card className="max-w-[480px]">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <Field label="Current password">
            <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Field
            label="New password"
            hint={short ? undefined : 'At least 10 characters.'}
            error={short ? `${10 - next.length} more character${10 - next.length === 1 ? '' : 's'} needed.` : undefined}
          >
            <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          </Field>
          <Field label="New password again" error={next2 && next2 !== next ? 'Does not match the new password.' : undefined}>
            <Input type="password" autoComplete="new-password" value={next2} onChange={(e) => setNext2(e.target.value)} />
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
          <Button type="submit" variant="primary" disabled={busy || !current || !next || !next2}>
            {busy ? 'Saving…' : 'Change password'}
          </Button>
        </form>
      </Card>
    </PageShell>
  );
}
