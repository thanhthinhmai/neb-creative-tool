'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Empty, Field, IconButton, Input, Menu, Modal, confirmDialog, toast } from '@/components/ui';
import { LibraryCard } from '../videos/LibraryCard';

export interface FolderCard {
  id: string;
  name: string;
  count: number;
  cover: string | null;
  canChange: boolean;
}

const FOLDER_ICON = (
  <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
  </svg>
);

const videos = (n: number) => `${n} video${n === 1 ? '' : 's'}`;

/** The folder cards of /folders: open, make, rename, delete. */
export function FoldersGrid({ folders, unfiled }: { folders: FolderCard[]; unfiled: number }) {
  const [naming, setNaming] = useState<{ id?: string; name: string } | null>(null);
  return (
    <>
      <div className="mb-3 flex min-h-9 flex-wrap items-center justify-between gap-2">
        <p className="text-[13.5px] text-ink-3">
          {folders.length ? `${folders.length} folder${folders.length === 1 ? '' : 's'}` : 'No folders yet'} ·{' '}
          <Link href="/videos?folder=none" className="hover:text-ink hover:underline">
            {videos(unfiled)} in no folder
          </Link>
        </p>
        <Button size="sm" variant="primary" onClick={() => setNaming({ name: '' })}>
          + New folder
        </Button>
      </div>
      {folders.length === 0 ? (
        <Empty
          title="No folders yet"
          action={
            <Button variant="primary" onClick={() => setNaming({ name: '' })}>
              Make a folder
            </Button>
          }
        >
          Make a folder for a campaign, a client or a product, then file videos in it from Videos (⋯ › Move to folder).
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {folders.map((f) => (
            <Folder key={f.id} f={f} onRename={() => setNaming({ id: f.id, name: f.name })} />
          ))}
        </div>
      )}
      {naming && <NameDialog folder={naming} onClose={() => setNaming(null)} />}
    </>
  );
}

function Folder({ f, onRename }: { f: FolderCard; onRename: () => void }) {
  const router = useRouter();
  const href = `/videos?folder=${f.id}`;
  async function remove() {
    const ok = await confirmDialog({
      title: `Delete the folder "${f.name}"?`,
      message: f.count ? `Its ${videos(f.count)} stay in the library, in no folder. Nothing is deleted but the folder.` : 'It is empty.',
      confirmLabel: 'Delete folder',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/folders/${f.id}`, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return toast.error(j.error ?? 'Could not delete the folder.');
    toast.success('Folder deleted.');
    router.refresh();
  }
  return (
    <LibraryCard
      aspect="16/10"
      media={
        <Link href={href} className="block h-full w-full" aria-label={f.name}>
          {f.cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={f.cover} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="grid h-full w-full place-items-center text-ink-4">{FOLDER_ICON}</span>
          )}
        </Link>
      }
    >
      <Link href={href} className="line-clamp-2 break-words text-[14.5px] font-medium leading-snug text-ink hover:underline" title={f.name}>
        {f.name}
      </Link>
      <p className="text-[13px] text-ink-3">{videos(f.count)}</p>
      <div className="mt-auto flex items-center gap-1.5 pt-2">
        <Button size="sm" variant="secondary" href={href} className="min-w-0 flex-1">
          Open
        </Button>
        <Menu
          label="More"
          trigger={(p) => (
            <IconButton size="sm" variant="secondary" label={p.title} onClick={p.onClick} aria-expanded={p['aria-expanded']} aria-haspopup={p['aria-haspopup']}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <circle cx="5" cy="12" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="19" cy="12" r="1.7" />
              </svg>
            </IconButton>
          )}
          items={[
            { label: 'Rename', onSelect: onRename, disabled: !f.canChange },
            { label: 'Delete folder', danger: true, onSelect: () => void remove(), disabled: !f.canChange },
          ]}
        />
      </div>
    </LibraryCard>
  );
}

function NameDialog({ folder, onClose }: { folder: { id?: string; name: string }; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(folder.name);
  const [busy, setBusy] = useState(false);
  const renaming = Boolean(folder.id);
  async function save() {
    if (!name.trim()) return;
    setBusy(true);
    const res = await fetch(renaming ? `/api/folders/${folder.id}` : '/api/folders', {
      method: renaming ? 'PATCH' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) return toast.error(j.error ?? (renaming ? 'Could not rename.' : 'Could not make the folder.'));
    toast.success(renaming ? 'Renamed.' : 'Folder made. File videos in it from Videos.');
    onClose();
    router.refresh();
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={renaming ? 'Rename folder' : 'New folder'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !name.trim() || name.trim() === folder.name} onClick={() => void save()}>
            {busy ? 'Saving…' : renaming ? 'Rename' : 'Make folder'}
          </Button>
        </>
      }
    >
      <Field label="Name" hint="A campaign, a client, a product…">
        <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      </Field>
    </Modal>
  );
}
