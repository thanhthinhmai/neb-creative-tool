'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, Input, Menu, Modal, Select, confirmDialog, toast } from '@/components/ui';

/** The users list's columns on a tablet and up (a phone stacks each row). */
const COLS = 'sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.3fr)_72px_40px]';

interface User {
  id: string;
  username: string;
  role: 'owner' | 'member';
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  sessions: number;
}

/**
 * Who can sign in to this app (owner only). Owners see everything; members use
 * the creative app but not Account or Settings.
 */
export function UsersSection() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ username: '', password: '', role: 'member' as 'owner' | 'member' });
  const [busy, setBusy] = useState(false);
  // "Reset password": the user, and the new password typed in the dialog.
  const [resetting, setResetting] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    let alive = true;
    void fetch('/api/auth/users', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive || !j) return;
        setUsers(j.users);
        setMe(j.me);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function send(method: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    const res = await fetch('/api/auth/users', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      toast(j.error ?? 'Could not change the user.', { tone: 'error' });
      return false;
    }
    setUsers(j.users);
    toast(done, { tone: 'success' });
    return true;
  }

  async function add() {
    if (await send('POST', form, `${form.username} added. Give them the password; they can change it under “Change password” in the menu by their name.`)) {
      setForm({ username: '', password: '', role: 'member' });
      setAdding(false);
    }
  }

  async function resetPassword() {
    if (!resetting || !newPassword) return;
    if (await send('PATCH', { id: resetting.id, action: 'reset', password: newPassword }, `Password of ${resetting.username} changed.`)) {
      setResetting(null);
      setNewPassword('');
    }
  }

  async function remove(u: User) {
    const ok = await confirmDialog({
      title: `Remove ${u.username}?`,
      message: 'They can no longer sign in to this app.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) void send('DELETE', { id: u.id }, `${u.username} removed.`);
  }

  const when = (s: string | null) => (s ? new Date(s).toLocaleString() : 'never');
  return (
    <Card>
      <CardHeader
        title="People who can sign in"
        description={
          <>
            <b className="font-medium text-ink-2">Owner</b>: everything, including Account and Settings. <b className="font-medium text-ink-2">Member</b>: makes
            videos and ads, but cannot see accounts, keys, proxies or settings.
          </>
        }
        actions={
          !adding && (
            <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
              Add user
            </Button>
          )
        }
      />

      {adding && (
        <div className="mb-4 grid gap-2 rounded-control border border-line bg-subtle p-4 sm:grid-cols-[1fr_1fr_140px]">
          <Input
            controlSize="sm"
            placeholder="User name"
            aria-label="User name"
            autoComplete="off"
            value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value })}
          />
          <Input
            controlSize="sm"
            placeholder="Password (10+ characters)"
            aria-label="Password"
            type="password"
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
          <Select controlSize="sm" aria-label="Role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'owner' | 'member' })}>
            <option value="member">Member</option>
            <option value="owner">Owner</option>
          </Select>
          <div className="flex flex-wrap justify-end gap-2 sm:col-span-3">
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={busy || !form.username || !form.password} onClick={() => void add()}>
              Add
            </Button>
          </div>
        </div>
      )}

      {!users ? (
        <p className="text-body text-ink-3">Reading…</p>
      ) : (
        <div role="table" aria-label="Users" className="text-[14px]">
          <div role="row" className={`hidden h-10 items-center border-b border-line text-caption font-medium text-ink-3 sm:grid ${COLS}`}>
            <span role="columnheader">User</span>
            <span role="columnheader">Role</span>
            <span role="columnheader">Last sign-in</span>
            <span role="columnheader" className="text-right">
              Browsers
            </span>
            <span role="columnheader" className="sr-only">
              Actions
            </span>
          </div>
          {users.map((u) => (
            <div role="row" key={u.id} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-line py-3 last:border-0 ${COLS}`}>
              <span role="cell" className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium text-ink" title={u.username}>
                  {u.username}
                </span>
                {u.id === me && <span className="shrink-0 text-caption text-ink-3">(you)</span>}
              </span>
              <span role="cell" className="order-3 col-span-2 flex flex-wrap items-center gap-1.5 sm:order-none sm:col-span-1">
                <Badge tone={u.role === 'owner' ? 'accent' : 'neutral'}>{u.role === 'owner' ? 'Owner' : 'Member'}</Badge>
                {u.disabled && <Badge tone="danger">Off</Badge>}
                <span className="text-[13px] text-ink-3 sm:hidden">
                  Last sign-in {when(u.lastLoginAt)} · {u.sessions} browser{u.sessions === 1 ? '' : 's'}
                </span>
              </span>
              <span role="cell" className="hidden text-[13px] text-ink-2 sm:block">
                {when(u.lastLoginAt)}
              </span>
              <span role="cell" className="hidden text-right tabular-nums text-ink-2 sm:block">
                {u.sessions}
              </span>
              <span role="cell" className="order-2 justify-self-end sm:order-none">
                <Menu
                  label={`Actions for ${u.username}`}
                  items={[
                    { label: 'Reset password', disabled: busy, onSelect: () => setResetting(u) },
                    u.id !== me && {
                      label: `Make ${u.role === 'owner' ? 'member' : 'owner'}`,
                      disabled: busy,
                      onSelect: () =>
                        void send(
                          'PATCH',
                          { id: u.id, action: 'role', role: u.role === 'owner' ? 'member' : 'owner' },
                          `${u.username} is now ${u.role === 'owner' ? 'a member' : 'an owner'}.`,
                        ),
                    },
                    u.sessions > 0 && {
                      label: 'Sign out everywhere',
                      disabled: busy,
                      onSelect: () =>
                        void send('PATCH', { id: u.id, action: 'signout' }, `${u.username} was signed out${u.id === me ? ' of your other browsers' : ''}.`),
                    },
                    u.id !== me && {
                      label: u.disabled ? 'Turn on' : 'Turn off',
                      disabled: busy,
                      onSelect: () =>
                        void send('PATCH', { id: u.id, action: u.disabled ? 'enable' : 'disable' }, `${u.username} turned ${u.disabled ? 'on' : 'off'}.`),
                    },
                    u.id !== me && 'divider',
                    u.id !== me && { label: 'Remove', danger: true, disabled: busy, onSelect: () => void remove(u) },
                  ]}
                />
              </span>
            </div>
          ))}
        </div>

      )}

      <Modal
        open={Boolean(resetting)}
        onClose={() => {
          setResetting(null);
          setNewPassword('');
        }}
        title={resetting ? `New password for ${resetting.username}` : ''}
        description="At least 10 characters. Their browsers are signed out."
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setResetting(null);
                setNewPassword('');
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" disabled={busy || !newPassword} onClick={() => void resetPassword()}>
              Change password
            </Button>
          </>
        }
      >
        <Input
          type="password"
          autoComplete="new-password"
          aria-label="New password"
          placeholder="New password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && newPassword && !busy && void resetPassword()}
          data-autofocus
        />
      </Modal>
    </Card>
  );
}
