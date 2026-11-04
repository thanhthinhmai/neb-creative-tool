'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, Field, Input, Menu, Modal, Notice, Select, confirmDialog, toast, type Tone } from '@/components/ui';

/** The key list's columns on a tablet and up (a phone stacks each row). */
const COLS = 'sm:grid-cols-[minmax(0,1.6fr)_minmax(0,0.9fr)_minmax(0,1.3fr)_minmax(0,1fr)_40px]';

interface Device {
  id: string;
  name: string | null;
  os: string | null;
  appVersion: string | null;
  lastIp: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  removedAt: string | null;
}

interface License {
  id: string;
  label: string;
  note: string | null;
  keyLast4: string;
  maxDevices: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  status: 'active' | 'revoked' | 'expired';
  lastSeenAt: string | null;
  devices: Device[];
}

const STATUS: Record<License['status'], { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'success' },
  revoked: { label: 'Revoked', tone: 'danger' },
  expired: { label: 'Ended', tone: 'warn' },
};

const OS: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

const when = (s: string | null, none = 'never') => (s ? new Date(s).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : none);
const day = (s: string | null) => (s ? new Date(s).toLocaleDateString([], { dateStyle: 'medium' }) : 'Never');
/** "2026-12-31" from an ISO date, for a date input. */
const dateInput = (s: string | null) => (s ? new Date(s).toISOString().slice(0, 10) : '');
/** The end of that day, local time. */
const endOfDay = (d: string) => (d ? new Date(`${d}T23:59:59`).toISOString() : null);

async function call(method: string, url: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> & { error?: string } }> {
  const res = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }).catch(
    () => null,
  );
  const j = res ? await res.json().catch(() => ({})) : {};
  return { ok: Boolean(res?.ok), j };
}

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, { tone: 'success' });
  } catch {
    toast('Could not copy — select the text and copy it.', { tone: 'error' });
  }
}

interface Form {
  label: string;
  note: string;
  maxDevices: string;
  ends: string;
}
const NEW: Form = { label: '', note: '', maxDevices: '1', ends: '' };

/** The fields of a key, for making and for editing one. */
function KeyFields({ value, onChange }: { value: Form; onChange: (f: Form) => void }) {
  const set = (p: Partial<Form>) => onChange({ ...value, ...p });
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_140px_170px]">
      <Field label="For" hint="The person who installs the app, e.g. “An — design”.">
        <Input controlSize="sm" autoComplete="off" maxLength={80} value={value.label} onChange={(e) => set({ label: e.target.value })} data-autofocus />
      </Field>
      <Field label="Computers" hint="At once.">
        <Select controlSize="sm" value={value.maxDevices} onChange={(e) => set({ maxDevices: e.target.value })}>
          {[1, 2, 3, 5, 10].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Ends" hint="Empty = never.">
        <Input controlSize="sm" type="date" value={value.ends} onChange={(e) => set({ ends: e.target.value })} />
      </Field>
      <Field label="Note" className="sm:col-span-3">
        <Input controlSize="sm" maxLength={500} value={value.note} onChange={(e) => set({ note: e.target.value })} />
      </Field>
    </div>
  );
}

/**
 * Settings › Licenses (only where this install issues keys): one key per
 * person who installs the desktop app. Revoking stops their app at its next
 * renewal — within 15 minutes when it is online, after 3 days when it is not.
 */
export function LicensesSection() {
  const [list, setList] = useState<License[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState<Form>(NEW);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ label: string; key: string; seats: number } | null>(null);
  const [editing, setEditing] = useState<{ l: License; form: Form } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch('/api/licenses', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setList(j.licenses))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const body = (f: Form) => ({ label: f.label, note: f.note, maxDevices: Number(f.maxDevices), expiresAt: endOfDay(f.ends) });

  async function create() {
    setBusy(true);
    const { ok, j } = await call('POST', '/api/licenses', body(form));
    setBusy(false);
    if (!ok) return toast(j.error ?? 'Could not make the key.', { tone: 'error' });
    setList(j.licenses as License[]);
    setMade({ label: form.label, key: j.key as string, seats: Number(form.maxDevices) });
    setForm(NEW);
    setAdding(false);
  }

  async function save() {
    if (!editing) return;
    setBusy(true);
    const { ok, j } = await call('PATCH', `/api/licenses/${editing.l.id}`, body(editing.form));
    setBusy(false);
    if (!ok) return toast(j.error ?? 'Could not save the key.', { tone: 'error' });
    setList(j.licenses as License[]);
    setEditing(null);
    toast('Saved — computers get it at their next renewal.', { tone: 'success' });
  }

  async function revoke(l: License, revoked: boolean) {
    if (revoked) {
      const ok = await confirmDialog({
        title: `Revoke the key of “${l.label}”?`,
        message:
          'Their app stops at its next renewal: within 15 minutes when the computer is online, at the latest after 3 days offline. Running work finishes first; nothing on their computer is deleted. You can turn the key back on later.',
        confirmLabel: 'Revoke',
        danger: true,
      });
      if (!ok) return;
    }
    const { ok, j } = await call('PATCH', `/api/licenses/${l.id}`, { revoked });
    if (!ok) return toast(j.error ?? 'Could not change the key.', { tone: 'error' });
    setList(j.licenses as License[]);
    toast(revoked ? `Key of “${l.label}” revoked.` : `Key of “${l.label}” works again.`, { tone: 'success' });
  }

  async function remove(l: License) {
    const ok = await confirmDialog({
      title: `Delete the key of “${l.label}”?`,
      message: 'Like revoking, and the key and its computers leave this list for good.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    const { ok: done, j } = await call('DELETE', `/api/licenses/${l.id}`);
    if (!done) return toast(j.error ?? 'Could not delete the key.', { tone: 'error' });
    setList(j.licenses as License[]);
  }

  async function removeDevice(l: License, d: Device) {
    const ok = await confirmDialog({
      title: d.removedAt ? `Let “${d.name ?? 'this computer'}” use the key again?` : `Remove “${d.name ?? 'this computer'}” from the key?`,
      message: d.removedAt
        ? 'It leaves the list and may activate the key again (if a seat is free).'
        : 'Its seat is freed for another computer, and this one stops at its next renewal. Use it when someone changes computers.',
      confirmLabel: d.removedAt ? 'Allow again' : 'Remove',
      danger: !d.removedAt,
    });
    if (!ok) return;
    const { ok: done, j } = await call('DELETE', `/api/licenses/${l.id}/devices/${d.id}`);
    if (!done) return toast(j.error ?? 'Could not change the computer.', { tone: 'error' });
    setList(j.licenses as License[]);
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Licenses"
          description="One key for each person who installs the desktop app. Their app checks it every 15 minutes: revoke it and the app stops within 15 minutes (online), or after 3 days at most (offline)."
          actions={
            !adding && (
              <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
                New key
              </Button>
            )
          }
        />

        {adding && (
          <div className="mb-4 space-y-4 rounded-control border border-line bg-subtle p-4">
            <KeyFields value={form} onChange={setForm} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" disabled={busy || !form.label.trim()} onClick={() => void create()}>
                Make key
              </Button>
            </div>
          </div>
        )}

        {!list ? (
          <p className="text-body text-ink-3">Reading…</p>
        ) : !list.length ? (
          <p className="text-body text-ink-3">No keys yet.</p>
        ) : (
          <div role="table" aria-label="License keys" className="text-[14px]">
            <div role="row" className={`hidden h-10 items-center gap-x-4 border-b border-line text-caption font-medium text-ink-3 sm:grid ${COLS}`}>
              <span role="columnheader">For</span>
              <span role="columnheader">Status</span>
              <span role="columnheader">Computers</span>
              <span role="columnheader">Last seen · ends</span>
              <span role="columnheader" className="sr-only">
                Actions
              </span>
            </div>
            {list.map((l) => {
              const active = l.devices.filter((d) => !d.removedAt);
              return (
                <div key={l.id} className="border-b border-line last:border-0">
                  <div role="row" className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-3 ${COLS}`}>
                    <span role="cell" className="min-w-0">
                      <span className="block truncate font-medium text-ink" title={l.label}>
                        {l.label}
                      </span>
                      <span className="block truncate text-[13px] text-ink-3" title={l.note ?? undefined}>
                        <code>CT-…{l.keyLast4}</code>
                        {l.note ? ` · ${l.note}` : ''}
                      </span>
                    </span>
                    <span role="cell" className="order-3 col-span-2 sm:order-none sm:col-span-1">
                      <Badge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Badge>
                    </span>
                    <span role="cell" className="order-4 col-span-2 min-w-0 text-[13px] text-ink-2 sm:order-none sm:col-span-1">
                      <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => setOpen(open === l.id ? null : l.id)}>
                        {active.length} of {l.maxDevices} in use
                      </button>
                      {active[0] && (
                        <span className="block truncate text-ink-3" title={active.map((d) => d.name).join(', ')}>
                          {active.map((d) => d.name ?? 'unnamed').join(', ')}
                        </span>
                      )}
                    </span>
                    <span role="cell" className="order-5 col-span-2 min-w-0 text-[13px] text-ink-2 sm:order-none sm:col-span-1">
                      <span className="block truncate">Seen {when(l.lastSeenAt)}</span>
                      <span className={`block truncate ${l.status === 'expired' ? 'text-danger' : 'text-ink-3'}`}>Ends {day(l.expiresAt)}</span>
                    </span>
                    <span role="cell" className="order-2 justify-self-end sm:order-none">
                      <Menu
                        label={`Actions for ${l.label}`}
                        items={[
                          { label: open === l.id ? 'Hide computers' : 'Computers', onSelect: () => setOpen(open === l.id ? null : l.id) },
                          {
                            label: 'Edit',
                            onSelect: () => setEditing({ l, form: { label: l.label, note: l.note ?? '', maxDevices: String(l.maxDevices), ends: dateInput(l.expiresAt) } }),
                          },
                          'divider',
                          l.revokedAt ? { label: 'Turn back on', onSelect: () => void revoke(l, false) } : { label: 'Revoke', danger: true, onSelect: () => void revoke(l, true) },
                          { label: 'Delete', danger: true, onSelect: () => void remove(l) },
                        ]}
                      />
                    </span>
                  </div>
                  {open === l.id && (
                    <div className="mb-3 rounded-control border border-line bg-subtle px-3 py-1 text-[13px]">
                      {!l.devices.length ? (
                        <p className="py-2 text-ink-3">No computer has used this key yet.</p>
                      ) : (
                        l.devices.map((d) => (
                          <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2 last:border-0">
                            <span className="min-w-0 flex-1">
                              <span className={`block truncate font-medium ${d.removedAt ? 'text-ink-3 line-through' : 'text-ink'}`}>{d.name ?? 'Unnamed computer'}</span>
                              <span className="block truncate text-ink-3">
                                {[OS[d.os ?? ''] ?? d.os, d.appVersion && `app ${d.appVersion}`, d.lastIp, `first ${when(d.firstSeenAt)}`, `seen ${when(d.lastSeenAt)}`]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </span>
                            {d.removedAt && <Badge tone="danger">Removed</Badge>}
                            <Button size="sm" variant="ghost" onClick={() => void removeDevice(l, d)}>
                              {d.removedAt ? 'Allow again' : 'Remove'}
                            </Button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(made)}
        onClose={() => setMade(null)}
        title={made ? `Key for “${made.label}”` : ''}
        description="Copy it now: it is shown only this once. Lost it? Delete the key and make a new one."
        width={560}
        footer={
          <Button variant="primary" onClick={() => made && void copy(made.key, 'Key copied.')}>
            Copy key
          </Button>
        }
      >
        {made && (
          <div className="space-y-3">
            <Input readOnly value={made.key} className="font-mono text-[16px] tracking-wide" aria-label="License key" onFocus={(e) => e.currentTarget.select()} />
            <Notice tone="info">They type it when they first open the app. It works on {made.seats === 1 ? 'one computer' : `up to ${made.seats} computers`} at once.</Notice>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing ? `Key of “${editing.l.label}”` : ''}
        description="Computers get the change at their next renewal."
        width={640}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={busy || !editing?.form.label.trim()} onClick={() => void save()}>
              Save
            </Button>
          </>
        }
      >
        {editing && <KeyFields value={editing.form} onChange={(f) => setEditing({ ...editing, form: f })} />}
      </Modal>
    </div>
  );
}
