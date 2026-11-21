'use client';

import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, Input, List, ListRow, Notice, confirmDialog } from '@/components/ui';
import { refreshAccountControls } from './AccountControls';
import { DbBackupSection } from './DbBackup';

interface Summary {
  apiKeys: number;
  proxies: number;
  codexSignIns: number;
  claudeSignIns: number;
  settings?: number;
  files: string[];
}

interface Copy extends Summary {
  name: string;
  at: number;
  kind: 'daily' | 'before-restore';
}

const describe = (s: Summary) =>
  [
    `${s.apiKeys} API key${s.apiKeys === 1 ? '' : 's'}`,
    `${s.proxies} prox${s.proxies === 1 ? 'y' : 'ies'}`,
    `${s.codexSignIns} ChatGPT · direct sign-in${s.codexSignIns === 1 ? '' : 's'}`,
    `${s.claudeSignIns} Claude · plan sign-in${s.claudeSignIns === 1 ? '' : 's'}`,
    s.settings ? `${s.settings} settings file${s.settings === 1 ? '' : 's'}` : null,
  ]
    .filter(Boolean)
    .join(', ');

/**
 * Backups: the database (./DbBackup.tsx), then the Accounts set-up and
 * settings — a password-protected file to download (and put back, here or on
 * another computer), and the daily copies kept on this computer.
 */
export function BackupSection() {
  const [copies, setCopies] = useState<Copy[] | null>(null);
  const [mode, setMode] = useState<'idle' | 'export' | 'import'>('idle');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [file, setFile] = useState<string | null>(null);
  const [preview, setPreview] = useState<(Summary & { createdAt: number }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch('/api/accounts/backup', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setCopies(j.copies))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  function reset() {
    setMode('idle');
    setPassword('');
    setPassword2('');
    setFile(null);
    setPreview(null);
    setError(null);
  }

  async function post(body: Record<string, unknown>) {
    const res = await fetch('/api/accounts/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(
      () => null,
    );
    return res;
  }

  async function download() {
    setBusy(true);
    setError(null);
    const res = await post({ action: 'export', password });
    setBusy(false);
    if (!res?.ok) {
      setError(((await res?.json().catch(() => ({}))) as { error?: string })?.error ?? 'Could not make the backup.');
      return;
    }
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'creative-tool-accounts.ctbackup';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    reset();
    setNote(`Saved ${name}. Keep the password: without it the file cannot be opened.`);
  }

  async function inspect() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const res = await post({ action: 'inspect', file, password });
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not open the backup.');
    else setPreview(j.summary);
  }

  async function restore(body: Record<string, unknown>, what: string) {
    const ok = await confirmDialog({
      title: `Put back ${what}?`,
      message: 'What is set up now is kept as a copy first, so this can be undone.',
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    const res = await post(body);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Could not put the backup back.');
      return;
    }
    setCopies(j.copies);
    reset();
    setNote(`Put back: ${describe(j.restored)}. Reload the page to see it; restart the worker (Settings › Worker) so it reads the restored sign-ins.`);
    void refreshAccountControls();
  }

  return (
    <div className="space-y-4">
      <DbBackupSection />
      <Card>
        <CardHeader
          title="Accounts and settings"
          description="API keys, proxies and who uses which, pacing, the ChatGPT · direct and Claude · plan sign-ins, and the General, Notifications and webhook settings, in one password-protected file."
          actions={
            mode === 'idle' && (
              <>
                <Button size="sm" variant="primary" onClick={() => setMode('export')}>
                  Download backup
                </Button>
                <Button size="sm" onClick={() => setMode('import')}>
                  Restore from file
                </Button>
              </>
            )
          }
        />

        {mode === 'export' && (
          <div className="space-y-3 rounded-control border border-line bg-subtle p-4">
            <p className="text-[13.5px] text-ink-2">The file holds keys and sign-ins, so it is locked with a password (at least 8 characters).</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Password" />
              <Input
                type="password"
                autoComplete="new-password"
                value={password2}
                onChange={(e) => setPassword2(e.target.value)}
                placeholder="Password again"
                aria-label="Password again"
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={reset}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" disabled={busy || password.length < 8 || password !== password2} onClick={() => void download()}>
                {busy ? 'Making…' : 'Download'}
              </Button>
            </div>
          </div>
        )}

        {mode === 'import' && (
          <div className="space-y-3 rounded-control border border-line bg-subtle p-4">
            <input
              type="file"
              accept=".ctbackup,application/octet-stream,application/json"
              aria-label="Backup file"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setPreview(null);
                setFile(f ? await f.text() : null);
              }}
              className="block w-full min-w-0 text-[13.5px] text-ink-2 file:mr-3 file:h-8 file:cursor-pointer file:rounded-control file:border file:border-line-strong file:bg-surface file:px-3 file:text-[13px] file:text-ink"
            />
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="The backup's password" aria-label="The backup's password" />
            {preview && (
              <Notice tone="info">
                Made {new Date(preview.createdAt).toLocaleString()}: {describe(preview)}.
              </Notice>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={reset}>
                Cancel
              </Button>
              {!preview ? (
                <Button size="sm" variant="primary" disabled={busy || !file || !password} onClick={() => void inspect()}>
                  {busy ? 'Opening…' : 'Open'}
                </Button>
              ) : (
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void restore({ action: 'restore', file, password }, 'this backup')}>
                  {busy ? 'Restoring…' : 'Restore'}
                </Button>
              )}
            </div>
          </div>
        )}

        {(error || note) && (
          <div className="mt-3 space-y-2">
            {error && <Notice tone="danger">{error}</Notice>}
            {note && mode === 'idle' && <Notice tone="success">{note}</Notice>}
          </div>
        )}
        <p className="mt-4 text-[13px] text-ink-3">
          Flow and ChatGPT browser windows are not included: sign in to them again after restoring on another computer.
        </p>
      </Card>

      <Card padded={false}>
        <div className="px-5 pt-5 lg:px-6 lg:pt-6">
          <CardHeader title="Copies of accounts and settings" description="One a day on this computer, kept for 7 days, and one before every restore." />
        </div>
        {!copies ? (
          <p className="px-5 pb-5 text-body text-ink-3 lg:px-6">Reading…</p>
        ) : !copies.length ? (
          <p className="px-5 pb-5 text-body text-ink-3 lg:px-6">None yet — the first is made the next time something here is saved.</p>
        ) : (
          <List className="border-t border-line">
            {copies.map((c) => {
              const title = c.kind === 'daily' ? c.name.replace('accounts-', '') : `Before restore · ${new Date(c.at).toLocaleString()}`;
              return (
                <ListRow
                  key={c.name}
                  className="px-5 hover:bg-transparent lg:px-6"
                  title={<span title={title}>{title}</span>}
                  meta={describe(c)}
                  actions={
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => void restore({ action: 'restore-copy', name: c.name }, `the copy of ${c.name.replace('accounts-', '')}`)}
                    >
                      Restore
                    </Button>
                  }
                />
              );
            })}
          </List>
        )}
      </Card>
    </div>
  );
}
