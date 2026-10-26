'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog, toast } from '@/components/ui';

/** Delete a video (a run) or a project still being prepared, after a confirm; the list reloads. */
export function DeleteButton(props: { url: string; name: string; what: 'video' | 'draft'; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const ok = await confirmDialog({
      title: `Delete "${props.name}"?`,
      message:
        props.what === 'video'
          ? 'Its shots, clips and plan are removed, and its files go to the trash (emptied after a week). Templates saved from it are kept.'
          : 'The draft and its analysis are removed.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await fetch(props.url, { method: 'DELETE' }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      toast.error(j.error ?? 'Could not delete.');
      return;
    }
    toast.success('Deleted.');
    router.refresh();
  }

  return (
    <button
      type="button"
      onClick={(e) => void remove(e)}
      disabled={busy}
      className={props.className ?? 'rounded-md border border-line px-2 py-0.5 text-rose-700 hover:bg-rose-50 disabled:opacity-40'}
    >
      {busy ? 'Deleting…' : 'Delete'}
    </button>
  );
}
