'use client';

import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, Field, Input, List, ListRow, Modal, Notice, Select, Switch, confirmDialog, toast } from '@/components/ui';

interface Dump {
  name: string;
  kind: 'auto' | 'manual' | 'before-restore' | 'before-migrate' | 'upload';
  at: number;
  bytes: number;
}

interface Status {
  method: string;
  available: boolean;
  problem: string | null;
  dir: string;
  settings: { enabled: boolean; hour: number; keep: number; copyDir: string };
  state: {
    last: { at: number; ok: boolean; name: string | null; bytes: number; ms: number; error: string | null; kind: string } | null;
    running: { kind: string; since: number } | null;
  };
  dumps: Dump[];
}

const KIND: Record<Dump['kind'], string> = { auto: 'Daily', manual: 'Made by hand', 'before-restore': 'Before restore', 'before-migrate': 'Before update', upload: 'Uploaded' };
const size = (b: number) => (b > 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : b > 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Database backups (lib/backup/db.ts): every video, project, static ad, user,
 * API token and webhook. A dump a day at the chosen hour, kept N days, with an
 * optional copy to a second folder; dump now, download, upload, restore (the
 * database as it is is dumped first, and a failed restore changes nothing).
 */
export function DbBackupSection() {
  const [s, setS] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<{ hour: string; keep: string; copyDir: string } | null>(null);
  const [restoring, setRestoring] = useState<Dump | null>(null);
  const [confirm, setConfirm] = useState('');

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/backup-db', { cache: 'no-store' }).catch(() => null);
    if (r?.ok) setS(await r.json());
  }, []);

  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/backup-db', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setS(j))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // While a dump runs, read again every 2 seconds.
  const running = Boolean(s?.state.running);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [running, load]);

  async function post(body: Record<string, unknown>) {
    const r = await fetch('/api/settings/backup-db', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok) setS(j);
    return { ok: Boolean(r?.ok), j };
  }

  async function runNow() {
    setBusy(true);
    const { ok, j } = await post({ action: 'run' });
    setBusy(false);
    if (!ok) toast(j.error ?? 'Could not start the backup.', { tone: 'error' });
  }

  async function saveSchedule(change: Record<string, unknown>) {
    setBusy(true);
    const { ok, j } = await post({ action: 'settings', ...change });
    setBusy(false);
    if (!ok) return toast(j.error ?? 'Could not save.', { tone: 'error' });
    toast('Saved.', { tone: 'success' });
    setForm(null);
  }

  async function upload(file: File) {
    setBusy(true);
    const fd = new FormData();
    fd.append('file', file);
    const r = await fetch('/api/settings/backup-db', { method: 'POST', body: fd }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    setBusy(false);
    if (!r?.ok) return toast(j.error ?? 'Could not upload the file.', { tone: 'error' });
    setS(j);
    toast(`Uploaded as ${j.kept.name}. Restore it from the list when you are ready.`, { tone: 'success' });
  }

  async function restore() {
    if (!restoring) return;
    setBusy(true);
    const { ok, j } = await post({ action: 'restore', name: restoring.name, confirm });
    setBusy(false);
    if (!ok) return toast(j.error ?? 'Could not restore.', { tone: 'error' });
    setRestoring(null);
    setConfirm('');
    toast(j.note, { tone: 'success' });
  }

  async function remove(d: Dump) {
    const ok = await confirmDialog({ title: `Delete ${d.name}?`, message: 'The file is removed from this computer.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    const r = await fetch(`/api/settings/backup-db?name=${encodeURIComponent(d.name)}`, { method: 'DELETE' }).catch(() => null);
    const j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) return toast(j.error ?? 'Could not delete.', { tone: 'error' });
    setS(j);
  }

  if (!s) {
    return (
      <Card>
        <CardHeader title="Database" description="Reading…" />
      </Card>
    );
  }
  const last = s.state.last;

  return (
    <Card padded={false}>
      <div className="px-5 pt-5 lg:px-6 lg:pt-6">
        <CardHeader
          title="Database"
          description="Every video, project, static ad, user, API token and webhook — everything in Postgres — as a pg_dump file. Generated images and videos (public/generated) are files, not in the database: copy that folder separately."
          actions={
            <>
              <Button size="sm" variant="primary" disabled={busy || running || !s.available} onClick={() => void runNow()}>
                {running ? 'Backing up…' : 'Back up now'}
              </Button>
              <label className={`inline-flex h-8 cursor-pointer items-center rounded-control border border-line-strong bg-surface px-3 text-[13px] text-ink hover:bg-subtle ${busy ? 'pointer-events-none opacity-50' : ''}`}>
                Upload .dump
                <input
                  type="file"
                  accept=".dump,application/octet-stream"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void upload(f);
                  }}
                />
              </label>
            </>
          }
        />

        <div className="space-y-3 pb-4">
          {!s.available && <Notice tone="danger">{s.problem}</Notice>}
          {last && !last.ok && <Notice tone="danger">The last backup ({when(last.at)}) failed: {last.error}</Notice>}
          {last?.ok && last.error && <Notice tone="warn">{last.error}</Notice>}

          <dl className="grid gap-x-4 gap-y-1.5 text-[14px] sm:grid-cols-[150px_minmax(0,1fr)]">
            <dt className="text-ink-3">Last backup</dt>
            <dd className="min-w-0 text-ink">
              {last?.ok ? `${when(last.at)} · ${size(last.bytes)} · ${(last.ms / 1000).toFixed(1)}s` : last ? 'failed' : 'none yet'}
            </dd>
            <dt className="text-ink-3">Made with</dt>
            <dd className="min-w-0 text-ink-2">{s.method}</dd>
            <dt className="text-ink-3">Kept in</dt>
            <dd className="min-w-0 break-all font-mono text-[13px] text-ink-2">{s.dir}</dd>
            <dt className="text-ink-3">Also copied to</dt>
            <dd className="min-w-0 break-all font-mono text-[13px] text-ink-2">{s.settings.copyDir || <span className="font-sans text-ink-3">no second folder</span>}</dd>
          </dl>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-control border border-line bg-subtle px-3.5 py-2.5">
            <Switch
              checked={s.settings.enabled}
              disabled={busy}
              onChange={(enabled) => void saveSchedule({ enabled })}
              label={
                <span className="text-[14px]">
                  Every day at <b className="font-medium text-ink">{String(s.settings.hour).padStart(2, '0')}:00</b>, kept {s.settings.keep} days
                </span>
              }
            />
            <Button size="sm" variant="ghost" onClick={() => setForm({ hour: String(s.settings.hour), keep: String(s.settings.keep), copyDir: s.settings.copyDir })}>
              Change
            </Button>
          </div>
        </div>
      </div>

      {!s.dumps.length ? (
        <p className="border-t border-line px-5 py-4 text-body text-ink-3 lg:px-6">No dumps yet.</p>
      ) : (
        <List className="border-t border-line">
          {s.dumps.map((d) => (
            <ListRow
              key={d.name}
              className="px-5 hover:bg-transparent lg:px-6"
              title={<span title={d.name}>{when(d.at)}</span>}
              meta={
                <span className="flex flex-wrap items-center gap-2">
                  <Badge tone={d.kind === 'before-restore' || d.kind === 'before-migrate' ? 'warn' : d.kind === 'upload' ? 'accent' : 'neutral'} className="h-5">
                    {KIND[d.kind]}
                  </Badge>
                  {size(d.bytes)}
                </span>
              }
              actions={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="ghost" href={`/api/settings/backup-db?download=${encodeURIComponent(d.name)}`} external>
                    Download
                  </Button>
                  <Button size="sm" disabled={busy || running} onClick={() => setRestoring(d)}>
                    Restore
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(d)} aria-label={`Delete ${d.name}`}>
                    Delete
                  </Button>
                </div>
              }
            />
          ))}
        </List>
      )}

      <Modal
        open={Boolean(form)}
        onClose={() => setForm(null)}
        title="Daily database backup"
        footer={
          <>
            <Button variant="ghost" onClick={() => setForm(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy} onClick={() => form && void saveSchedule({ hour: Number(form.hour), keep: Number(form.keep), copyDir: form.copyDir })}>
              Save
            </Button>
          </>
        }
      >
        {form && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="At" hint="This computer’s time.">
              <Select controlSize="sm" value={form.hour} onChange={(e) => setForm({ ...form, hour: e.target.value })}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Keep for (days)" hint="Daily and by-hand dumps. Before-restore and uploaded ones: 30 days.">
              <Input controlSize="sm" inputMode="numeric" value={form.keep} onChange={(e) => setForm({ ...form, keep: e.target.value })} />
            </Field>
            <Field
              label="Also copy to"
              hint="A full folder path on another disk or a mounted share (e.g. D:\Backups\creative, /mnt/backup/creative), so a dead disk does not take the backups with it. Empty = none."
              className="sm:col-span-2"
            >
              <Input controlSize="sm" className="font-mono" value={form.copyDir} onChange={(e) => setForm({ ...form, copyDir: e.target.value })} />
            </Field>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(restoring)}
        onClose={() => {
          setRestoring(null);
          setConfirm('');
        }}
        title={restoring ? `Restore the database from ${when(restoring.at)}?` : ''}
        description="Everything in the database is replaced by this dump: videos, projects, ads, users, tokens and webhooks made since then are gone."
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setRestoring(null);
                setConfirm('');
              }}
            >
              Cancel
            </Button>
            <Button variant="danger" disabled={busy || confirm !== 'RESTORE'} onClick={() => void restore()}>
              {busy ? 'Restoring…' : 'Restore'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Notice tone="warn">
            Let the worker finish what it is making first (Settings › Worker). The database as it is now is saved as a “Before restore” dump, and a restore that fails changes nothing. Afterwards restart the worker there; you
            may have to sign in again.
          </Notice>
          <Field label="Type RESTORE to confirm">
            <Input controlSize="sm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" data-autofocus />
          </Field>
        </div>
      </Modal>
    </Card>
  );
}
