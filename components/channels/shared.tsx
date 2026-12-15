'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Field, Input, Modal, Textarea, toast } from '@/components/ui';
import { PLATFORM_LABEL, type Platform } from '@/lib/channels/platform';

/** Bits both /channels and /channels/[id] use: the platform pill, the ⋯ icon, scanning, editing a channel. */

export const MORE_ICON = (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <circle cx="5" cy="12" r="1.7" />
    <circle cx="12" cy="12" r="1.7" />
    <circle cx="19" cy="12" r="1.7" />
  </svg>
);

export function PlatformBadge({ platform }: { platform: Platform }) {
  return <Badge tone="neutral">{PLATFORM_LABEL[platform] ?? platform}</Badge>;
}

/** POST a JSON body (or none); the answer's JSON and whether it was ok. */
export async function send(url: string, method: string, body?: unknown): Promise<{ ok: boolean; j: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const j = res ? await res.json().catch(() => ({})) : {};
  return { ok: Boolean(res?.ok), j };
}

/** "Scan now": reads the channel's latest videos (up to a minute or two for YouTube) and says what it found. */
export function useScan(id: string) {
  const router = useRouter();
  const [scanning, setScanning] = useState(false);
  async function scan() {
    setScanning(true);
    const { ok, j } = await send(`/api/channels/${id}/scan`, 'POST');
    setScanning(false);
    router.refresh();
    if (!ok) return toast.error(String(j.error ?? 'Could not scan the channel.'));
    const added = Number(j.added ?? 0);
    const outliers = Number(j.outliers ?? 0);
    const suggested = Number(j.suggestions ?? 0);
    toast.success(
      `Scanned ${j.videos} videos${added ? `, ${added} new` : ''}${outliers ? ` · ${outliers} outlier${outliers === 1 ? '' : 's'}` : ''}${suggested ? ` · ${suggested} post${suggested === 1 ? '' : 's'} to confirm` : ''}.`,
    );
  }
  return { scanning, scan };
}

/** Rename a channel and change its note. An empty name goes back to the platform's. */
export function EditChannelDialog({ channel, onClose }: { channel: { id: string; name: string | null; handle: string; note: string | null }; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(channel.name ?? '');
  const [note, setNote] = useState(channel.note ?? '');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const { ok, j } = await send(`/api/channels/${channel.id}`, 'PATCH', { name, note });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    toast.success('Saved.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Name and note"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" hint={`Left empty, the channel's own name is shown (${channel.handle}).`}>
          <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Note" hint="Why you follow it, what to watch for…">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} />
        </Field>
      </div>
    </Modal>
  );
}

export interface Manager {
  id: string;
  username: string;
}

/** "Managed by anna, binh" / "No manager yet" under one of our channels (`inline`: a span, inside a page header's paragraph). */
export function ManagersLine({ managers, className, inline }: { managers: Manager[]; className?: string; inline?: boolean }) {
  const Tag = inline ? 'span' : 'p';
  return (
    <Tag className={`truncate text-caption text-ink-3 ${className ?? ''}`} title="Members see this channel, and the videos tagged to it, only when they manage it.">
      {managers.length ? `Managed by ${managers.map((m) => m.username).join(', ')}` : 'No manager yet (only the owner sees it)'}
    </Tag>
  );
}

/** The owner picks who manages one of our channels (PUT /api/channels/:id/managers). */
export function ManagersDialog({ channel, users, onClose }: { channel: { id: string; name: string | null; handle: string; managers: Manager[] }; users: Manager[]; onClose: () => void }) {
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>(channel.managers.map((m) => m.id));
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const { ok, j } = await send(`/api/channels/${channel.id}/managers`, 'PUT', { userIds: picked });
    setBusy(false);
    if (!ok) return toast.error(String(j.error ?? 'Could not save.'));
    toast.success('Managers saved.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title="Managers"
      description={`Who manages ${channel.name || channel.handle}. A member sees this channel and the videos tagged to it only when they manage it. Owners see every channel, so only members are listed.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      {users.length ? (
        <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          {users.map((u) => (
            <label key={u.id} className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-[14px] hover:bg-subtle">
              <input
                type="checkbox"
                checked={picked.includes(u.id)}
                onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, u.id] : cur.filter((x) => x !== u.id)))}
                className="size-4 accent-[var(--color-accent)]"
              />
              <span className="min-w-0 truncate">{u.username}</span>
            </label>
          ))}
        </div>
      ) : (
        <p className="text-secondary text-ink-3">No one to pick yet: add members in Settings › Users.</p>
      )}
    </Modal>
  );
}
