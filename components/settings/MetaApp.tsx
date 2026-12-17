'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge, Button, Card, CardHeader, Input, confirmDialog, toast } from '@/components/ui';

interface Check {
  at: number;
  ok: boolean;
  appName?: string;
  error?: string;
}
interface View {
  app: { appId: string; secret: string; savedAt: number; check: Check | null } | null;
}

const when = (t: number) => new Date(t).toLocaleString();

/**
 * Settings › Meta app: the App ID and App Secret our Instagram and Facebook
 * channels connect through. Saved sealed on this computer; each save is
 * checked with Meta at once, so a wrong pair shows here, not later.
 */
export function MetaAppSection() {
  const [v, setV] = useState<View | null>(null);
  const [appId, setAppId] = useState('');
  const [secret, setSecret] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/meta', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: View | null) => {
        if (alive && j) setV(j);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function post(body: Record<string, unknown>, what: string) {
    setBusy(what);
    const res = await fetch('/api/settings/meta', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (res?.ok && j && 'app' in j) setV(j as View);
    return { ok: Boolean(res?.ok), j: j as View & { error?: string } };
  }

  async function save() {
    const { ok, j } = await post({ action: 'save', appId, appSecret: secret }, 'save');
    if (!ok) return toast(j.error ?? 'Could not save.', { tone: 'error' });
    setSecret('');
    setEditing(false);
    const c = j.app?.check;
    if (c?.ok) toast(`Saved. Meta knows this app${c.appName ? `: ${c.appName}` : ''}.`, { tone: 'success' });
    else toast(`Saved, but Meta refused it: ${c?.error ?? 'unknown reason'}`, { tone: 'error' });
  }

  async function check() {
    const { ok, j } = await post({ action: 'check' }, 'check');
    if (!ok) return toast(j.error ?? 'Could not check.', { tone: 'error' });
    const c = j.app?.check;
    toast(c?.ok ? `Works${c.appName ? `: ${c.appName}` : ''}.` : (c?.error ?? 'Meta refused it.'), { tone: c?.ok ? 'success' : 'error' });
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Remove the Meta app?',
      message: 'The App ID and App Secret are deleted from this computer. Instagram and Facebook channels can no longer update by themselves until an app is saved again.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    await post({ action: 'clear' }, 'clear');
    setAppId('');
    setSecret('');
    setEditing(false);
  }

  const app = v?.app ?? null;
  const showForm = !app || editing;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Meta app"
          description="Instagram and Facebook give a video’s numbers only to an app the channel has allowed. Save your Meta app here; each of our Instagram and Facebook channels then connects through it once."
        />
        {!v ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : (
          <div className="space-y-4">
            {app && !editing && (
              <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-subtle px-3 py-2">
                {app.check?.ok ? <Badge tone="success">Works</Badge> : app.check ? <Badge tone="danger">Refused</Badge> : <Badge>Not checked</Badge>}
                <span className="min-w-0 flex-1 basis-[220px] truncate font-mono text-[13px] text-ink-2">
                  App ID {app.appId} · secret {app.secret}
                  {app.check?.appName ? ` · ${app.check.appName}` : ''}
                </span>
                <Button size="sm" variant="ghost" onClick={() => void check()} disabled={busy !== null}>
                  {busy === 'check' ? 'Checking…' : 'Check'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setAppId(app.appId);
                    setEditing(true);
                  }}
                >
                  Replace
                </Button>
                <Button size="sm" variant="ghost" className="text-danger" onClick={() => void remove()} aria-label="Remove the Meta app">
                  Remove
                </Button>
              </div>
            )}
            {app?.check && !app.check.ok && !editing && <p className="text-[13px] text-danger">{app.check.error}</p>}
            {app?.check && !editing && <p className="text-[13px] text-ink-3">Last checked {when(app.check.at)}.</p>}

            {showForm && (
              <div className="grid gap-3 md:grid-cols-2">
                <label className="min-w-0 space-y-1.5">
                  <span className="text-caption font-semibold text-ink-2">App ID</span>
                  <Input controlSize="sm" inputMode="numeric" autoComplete="off" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="e.g. 1213600606518802" className="font-mono" />
                </label>
                <label className="min-w-0 space-y-1.5">
                  <span className="text-caption font-semibold text-ink-2">App Secret</span>
                  <Input
                    type="password"
                    controlSize="sm"
                    autoComplete="off"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={app ? 'Empty keeps the saved secret' : '32 letters and digits'}
                    className="font-mono"
                  />
                </label>
                <div className="flex flex-wrap gap-2 md:col-span-2">
                  <Button size="sm" onClick={() => void save()} disabled={busy !== null || !appId.trim() || (!app && !secret.trim())}>
                    {busy === 'save' ? 'Checking with Meta…' : 'Save and check'}
                  </Button>
                  {editing && (
                    <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                      Cancel
                    </Button>
                  )}
                </div>
              </div>
            )}
            <p className="text-[13px] text-ink-3">The App Secret is kept encrypted on this computer and never shown again, only its last 4 characters.</p>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Where to find them" />
        <ol className="list-decimal space-y-1.5 pl-5 text-body text-ink-2">
          <li>
            Open{' '}
            <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-ink">
              developers.facebook.com/apps
            </a>{' '}
            and pick an app of type <b>Business</b> (Create App if you have none). A Consumer app cannot read Instagram or Page numbers.
          </li>
          <li>
            The <b>App ID</b> is under the app’s name. The <b>App Secret</b> is in App settings › Basic › App secret › Show.
          </li>
          <li>
            In App roles › Roles, add the Facebook account of each person who holds one of our Instagram or Facebook channels as a <b>Tester</b>; they accept the invite once.
          </li>
        </ol>
        <p className="mt-3 text-[13px] text-ink-3">
          Step by step: <Link href="/guide/kenh" className="underline underline-offset-2 hover:text-ink">Guide › Kênh</Link>.
        </p>
      </Card>
    </div>
  );
}
