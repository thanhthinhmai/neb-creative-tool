'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Field, Input, Modal, Notice, Textarea, buttonClass, toast } from '@/components/ui';

/**
 * Keep a finished video as a template (its shots, timing, words and QC
 * notes), to make the same video for another product. The save runs in the
 * background (POST /api/templates/save): it takes minutes, so the page can be
 * left, and asking again while it runs does not start a second one. When it
 * is done the button links to the new template.
 * Only videos made from a reference (a project) can be.
 */

export interface TemplateSave {
  id: string;
  status: 'working' | 'done' | 'failed';
  templateId: string | null;
  error: string | null;
  name: string;
}

/** The latest save of a video, polled while it runs, and why the video cannot be saved (null when it can). */
export function useTemplateSave(projectId: string | null) {
  const router = useRouter();
  const [save, setSave] = useState<TemplateSave | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchSave = useCallback(
    () =>
      projectId
        ? fetch(`/api/templates/save?projectId=${projectId}`, { cache: 'no-store' })
            .then((r) => (r.ok ? (r.json() as Promise<{ save: TemplateSave | null; blocked?: string | null }>) : null))
            .catch(() => null)
        : Promise.resolve(null),
    [projectId],
  );

  // Poll while working; tell the person when it ends.
  useEffect(() => {
    if (save?.status !== 'working') return;
    timer.current = setTimeout(() => {
      void fetchSave().then((j) => {
        const next = j?.save;
        if (!next) return;
        setSave(next);
        if (next.status === 'done') {
          toast(`Template "${next.name}" saved.`, {
            tone: 'success',
            action: { label: 'Open', onClick: () => router.push(`/templates?tab=video&focus=${next.templateId}`) },
          });
        } else if (next.status === 'failed') toast.error(next.error ?? 'The template could not be saved.');
      });
    }, 3000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [save, fetchSave, router]);

  useEffect(() => {
    let alive = true;
    void fetchSave().then((j) => {
      if (!alive || !j) return;
      if (j.save) setSave(j.save);
      setBlocked(j.blocked ?? null);
    });
    return () => {
      alive = false;
    };
  }, [fetchSave]);

  return { save, setSave, blocked };
}

/** The save form: name, what products it fits, a description. */
export function SaveTemplateDialog({
  projectId,
  defaultName,
  open,
  onClose,
  onStarted,
}: {
  projectId: string;
  defaultName: string;
  open: boolean;
  onClose: () => void;
  onStarted: (s: TemplateSave) => void;
}) {
  const [name, setName] = useState(defaultName.replace(/ — .*$/, '') + ' template');
  const [productKind, setProductKind] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/templates/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, name, productKind, description }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) {
      setError(j.error ?? 'Could not start the save.');
      return;
    }
    onStarted(j.save);
    toast.info(j.already ? 'This video is already being saved as a template.' : 'Saving as a template — this takes a few minutes. You can leave the page.');
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Save as template"
      description="Keeps this video's shots, timing, words and QC notes, to make it again for another product."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !name.trim()} onClick={() => void start()}>
            {busy ? 'Starting…' : 'Save template'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Template name">
          <Input data-autofocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <Field label="What products is it for?" hint='e.g. "baseball jersey on a hanger" — used to warn when it is used for something very different.'>
          <Input value={productKind} onChange={(e) => setProductKind(e.target.value)} />
        </Field>
        <Field label="Description (optional)">
          <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  );
}

/** A button that opens the save form, shows the save while it runs, and links to the template when done. */
export function SaveTemplateButton(props: { projectId: string; defaultName: string; className?: string; label?: string }) {
  const { save, setSave, blocked } = useTemplateSave(props.projectId);
  const [open, setOpen] = useState(false);
  const cls = props.className ?? buttonClass('secondary', 'md');

  if (save?.status === 'done' && save.templateId)
    return (
      <a href={`/templates?tab=video&focus=${save.templateId}`} className={cls} title="Open the template">
        ✓ Template saved · Open
      </a>
    );
  // Refused before the form (lib/social/templateCheck.ts): disabled, with the reason ON the page
  // under it, as "Open in Editor" does — a reason only on hover read as a button that does nothing.
  if (blocked && save?.status !== 'working')
    return (
      <span className="flex max-w-[280px] flex-col items-start sm:items-end">
        <span title={blocked} className="inline-flex cursor-not-allowed">
          <button type="button" disabled aria-description={blocked} className={cls}>
            {props.label ?? '☆ Save as template'}
          </button>
        </span>
        <span className="mt-1 text-caption text-ink-3 sm:text-right">{blocked}</span>
      </span>
    );
  return (
    <>
      <button
        type="button"
        disabled={save?.status === 'working'}
        onClick={() => setOpen(true)}
        title={save?.status === 'failed' ? (save.error ?? '') : 'Keep this video as a template, to make it again for another product'}
        className={cls}
      >
        {save?.status === 'working' ? 'Saving template…' : (props.label ?? '☆ Save as template')}
      </button>
      <SaveTemplateDialog projectId={props.projectId} defaultName={props.defaultName} open={open} onClose={() => setOpen(false)} onStarted={setSave} />
    </>
  );
}
