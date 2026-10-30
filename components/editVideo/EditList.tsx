'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, CardHeader, Empty, Field, Input, MediaCard, Menu, Notice, confirmDialog, toast } from '@/components/ui';

interface EditRow {
  id: string;
  name: string;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  previewUrl: string | null;
  updatedAt: string;
}

const STATUS = {
  processing: { label: 'Analysing', tone: 'accent' as const },
  ready: { label: 'Ready', tone: 'success' as const },
  failed: { label: 'Failed', tone: 'danger' as const },
};

/** Edit video: upload a video, then edit it by chatting (components/editVideo/EditWorkspace.tsx). */
export function EditList() {
  const router = useRouter();
  const [edits, setEdits] = useState<EditRow[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/video-edit', { cache: 'no-store' }).catch(() => null);
    const j = res?.ok ? await res.json() : null;
    if (j) setEdits(j.edits);
    return (j?.edits ?? []) as EditRow[];
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const rows = await load();
      if (alive && rows.some((r) => r.status === 'processing')) timer = setTimeout(tick, 4000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [load]);

  async function upload() {
    if (!file && !link.trim()) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('video', file ?? link.trim());
    if (name.trim()) form.append('name', name.trim());
    const res = await fetch('/api/video-edit', { method: 'POST', body: form }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok || !j.id) {
      setError(j.error ?? 'The upload failed.');
      return;
    }
    router.push(`/edit-video/${j.id}`);
  }

  async function remove(e: EditRow) {
    if (!(await confirmDialog({ title: `Delete “${e.name}”?`, message: 'The edit and its chat are removed. The uploaded file is kept in storage.', confirmLabel: 'Delete', danger: true }))) return;
    const res = await fetch(`/api/video-edit/${e.id}`, { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) toast(((await res?.json().catch(() => ({}))) as { error?: string })?.error ?? 'Could not delete it.', { tone: 'error' });
    void load();
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Upload a video" description="MP4, MOV, WebM or MKV up to 300 MB, or a link to one. It is cut into shots and its speech written down; then you edit it by chatting." />
        <div className="mt-4 space-y-4">
          <div
            onClick={() => input.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) setFile(f);
            }}
            className="flex min-h-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-card border border-dashed border-line-strong bg-subtle px-4 py-6 text-center hover:bg-selected"
          >
            <p className="text-body text-ink-2">{file ? file.name : 'Drop a video here, or click to choose one'}</p>
            {file && <p className="text-caption text-ink-3 tabular-nums">{(file.size / 1024 / 1024).toFixed(1)} MB</p>}
            <input ref={input} type="file" accept="video/*" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Or a link to the video file">
              <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…/video.mp4" disabled={Boolean(file)} />
            </Field>
            <Field label="Name (optional)">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ginzan Onsen — TikTok cut" maxLength={120} />
            </Field>
          </div>
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex flex-wrap justify-end gap-2">
            {file && (
              <Button variant="ghost" onClick={() => setFile(null)}>
                Clear
              </Button>
            )}
            <Button variant="primary" disabled={busy || (!file && !link.trim())} onClick={() => void upload()}>
              {busy ? 'Uploading…' : 'Upload and edit'}
            </Button>
          </div>
        </div>
      </Card>

      {!edits ? (
        <p className="text-body text-ink-3">Reading…</p>
      ) : !edits.length ? (
        <Empty title="No edits yet">Upload a video above to start.</Empty>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {edits.map((e) => (
            <MediaCard
              key={e.id}
              aspect="9/16"
              media={
                e.previewUrl ? (
                  <video src={`${e.previewUrl}#t=0.5`} muted playsInline preload="metadata" className="size-full object-cover" />
                ) : (
                  <div className="flex size-full items-center justify-center bg-subtle text-caption text-ink-3">{e.status === 'failed' ? 'Failed' : 'Analysing…'}</div>
                )
              }
              overlay={<Badge tone={STATUS[e.status].tone} pulse={e.status === 'processing'}>{STATUS[e.status].label}</Badge>}
            >
              <a href={`/edit-video/${e.id}`} className="line-clamp-2 text-[14.5px] font-medium text-ink hover:underline">
                {e.name}
              </a>
              {e.error && <p className="mt-1 line-clamp-2 text-caption text-danger">{e.error}</p>}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-caption text-ink-3">{new Date(e.updatedAt).toLocaleString()}</span>
                <Menu label={`More for ${e.name}`} items={[{ label: 'Delete', danger: true, onSelect: () => void remove(e) }]} />
              </div>
            </MediaCard>
          ))}
        </div>
      )}
    </div>
  );
}
