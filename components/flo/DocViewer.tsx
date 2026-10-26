'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Input, Menu, Modal, Notice, Spinner, Textarea, confirmDialog, toast } from '@/components/ui';
import { Markdown } from './Markdown';

export interface FloDocument {
  id: string;
  kind: 'brand_brief' | 'document' | 'research' | 'image' | 'video';
  title: string;
  body: string;
  mediaUrl: string | null;
  skill: string | null;
  createdAt: string;
  updatedAt: string;
}

export const KIND_LABEL: Record<FloDocument['kind'], string> = {
  brand_brief: 'Brand brief',
  document: 'Document',
  research: 'Research',
  image: 'Image',
  video: 'Clip',
};

/** "My hooks.md" from a title, safe for any file system. */
function fileName(title: string, ext: string) {
  const base =
    title
      .normalize('NFC')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim()
      .slice(0, 80) || 'document';
  return `${base}.${ext}`;
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/**
 * One saved document, in a dialog: read it, edit it (a writer's copy is meant
 * to be rewritten), copy or download it, and send it on — a script to Video
 * Ads, headlines and facts to Static Ads.
 */
export function DocViewer({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged?: () => void }) {
  const [doc, setDoc] = useState<FloDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    // A new id remounts this dialog (key={id} where it is used), so it starts empty.
    void fetch(`/api/flo/documents/${id}`, { cache: 'no-store' })
      .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(r.status === 404 ? 'This document no longer exists.' : 'Could not open the document.'))))
      .then((j) => {
        if (!alive) return;
        setDoc(j.document);
        setTitle(j.document.title);
        setBody(j.document.body);
      })
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [id]);

  async function save() {
    if (!doc) return;
    setBusy(true);
    const res = await fetch(`/api/flo/documents/${doc.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, body }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return toast.error('Could not save the document.');
    const j = await res.json();
    setDoc(j.document);
    setEditing(false);
    toast.success('Saved.');
    onChanged?.();
  }

  async function remove() {
    if (!doc) return;
    if (
      !(await confirmDialog({ title: `Delete "${doc.title}"?`, message: 'It is removed from the library for everyone.', confirmLabel: 'Delete', danger: true }))
    )
      return;
    const res = await fetch(`/api/flo/documents/${doc.id}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) return toast.error('Could not delete it.');
    toast.success('Deleted.');
    onChanged?.();
    onClose();
  }

  const text = doc ? `# ${doc.title}\n\n${doc.body}` : '';
  const isMedia = doc?.kind === 'image' || doc?.kind === 'video';

  return (
    <Modal
      open={Boolean(id)}
      onClose={onClose}
      width={820}
      title={
        doc ? (
          editing ? (
            <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
          ) : (
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-words">{doc.title}</span>
              <Badge tone={doc.kind === 'brand_brief' ? 'accent' : 'neutral'}>{KIND_LABEL[doc.kind]}</Badge>
            </span>
          )
        ) : (
          'Document'
        )
      }
      description={doc ? `Updated ${new Date(doc.updatedAt).toLocaleString()}${doc.skill ? ` · from the ${doc.skill} skill` : ''}` : undefined}
      footer={
        doc && (
          <div className="flex w-full flex-wrap items-center gap-2">
            {editing ? (
              <>
                <Button variant="primary" disabled={busy} onClick={() => void save()}>
                  {busy ? 'Saving…' : 'Save'}
                </Button>
                <Button variant="ghost" onClick={() => (setEditing(false), setTitle(doc.title), setBody(doc.body))}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                {/* Copy / download / edit / delete live in one ⋯ menu; the hand-offs are the main actions. */}
                <Menu
                  up
                  align="start"
                  label="Document actions"
                  items={[
                    !isMedia && { label: 'Copy text', onSelect: () => void navigator.clipboard.writeText(text).then(() => toast.success('Copied.')) },
                    !isMedia && { label: 'Download .md', onSelect: () => download(fileName(doc.title, 'md'), text) },
                    !isMedia && { label: 'Edit', onSelect: () => setEditing(true) },
                    isMedia && doc.mediaUrl ? { label: 'Open file', onSelect: () => window.open(doc.mediaUrl!, '_blank', 'noreferrer') } : null,
                    'divider',
                    { label: 'Delete', danger: true, onSelect: () => void remove() },
                  ]}
                />
                {!isMedia && (
                  <Button variant="ghost" onClick={() => void navigator.clipboard.writeText(text).then(() => toast.success('Copied.'))}>
                    Copy
                  </Button>
                )}
                {!isMedia && doc.kind !== 'brand_brief' && (
                  <span className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
                    <Button href={`/vsl?doc=${doc.id}`} title="Open the script wizard with this text as the script">
                      Video script
                    </Button>
                    <Button href={`/create?doc=${doc.id}`} title="Start a video ad from a reference, with this as its brief">
                      Use in Video Ads
                    </Button>
                    <Button href={`/static?doc=${doc.id}`} variant="primary" title="Clone an image ad with these lines as its facts and headlines">
                      Use in Static Ads
                    </Button>
                  </span>
                )}
              </>
            )}
          </div>
        )
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      {!doc && !error && (
        <div className="flex justify-center py-10">
          <Spinner size={22} />
        </div>
      )}
      {doc &&
        (editing ? (
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={18} className="font-mono text-[13.5px]" />
        ) : doc.kind === 'image' && doc.mediaUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={doc.mediaUrl} alt={doc.title} className="mx-auto max-h-[60vh] rounded-control" />
        ) : doc.kind === 'video' && doc.mediaUrl ? (
          <video src={doc.mediaUrl} controls className="mx-auto max-h-[60vh] rounded-control" />
        ) : (
          <div className="max-h-[60vh] overflow-y-auto pr-1">
            <Markdown text={doc.body} />
          </div>
        ))}
    </Modal>
  );
}
