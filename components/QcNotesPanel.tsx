'use client';

import { useEffect, useState } from 'react';
import { Button, Field, Textarea } from '@/components/ui';

interface Notes {
  social: boolean;
  projectId?: string;
  productFacts?: string;
  /** The library product it is for; null when it was not picked there. */
  libraryProduct?: string | null;
  templateId?: string | null;
  templateName?: string | null;
  templateNotes?: string;
  shotNotes?: string[];
}

/**
 * What the frame and clip checks are told besides the pictures: the product
 * facts the user confirmed (this clone) and the template's notes (every clone
 * of the template). Saving changes nothing already made — the next check
 * reads them.
 */
export function QcNotesPanel({ runId }: { runId: string }) {
  const [notes, setNotes] = useState<Notes | null>(null);
  const [facts, setFacts] = useState('');
  const [keep, setKeep] = useState(true);
  const [tplNotes, setTplNotes] = useState('');
  const [shotNotes, setShotNotes] = useState<string[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [why, setWhy] = useState('');
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch(`/api/runs/${runId}/qc-notes`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Notes | null) => {
        if (!alive || !j) return;
        setNotes(j);
        setFacts(j.productFacts ?? '');
        setTplNotes(j.templateNotes ?? '');
        setShotNotes(j.shotNotes ?? []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [runId]);

  if (!notes?.social) return null;

  async function save(key: string, body: Record<string, unknown>) {
    setSaving(key);
    setSaved(null);
    const res = await fetch(`/api/runs/${runId}/qc-notes`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSaving(null);
    setSaved(res?.ok ? key : `error:${key}`);
    if (!res?.ok) setWhy(String((await res?.json().catch(() => null))?.error ?? 'Could not save'));
  }

  const status = (key: string) =>
    saving === key ? 'Saving…' : saved === key ? '✓ Saved — the next check uses it' : saved === `error:${key}` ? why : '';
  const statusTone = (key: string) => (saved === `error:${key}` ? 'text-danger' : saved === key ? 'text-success' : 'text-ink-3');

  return (
    <details className="group mt-6 rounded-card border border-line bg-surface" open={Boolean(notes.productFacts || notes.templateNotes)}>
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-subsection text-ink">QC notes</span>
          <span className="block text-secondary text-ink-3">What the frame and clip checks are told besides the pictures.</span>
        </span>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
          className="mt-1 shrink-0 text-ink-3 transition-transform group-open:rotate-180"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>

      <div className="space-y-5 border-t border-line px-5 py-4">
        <div className={`grid gap-5 ${notes.templateId ? 'lg:grid-cols-2' : ''}`}>
          <div className="min-w-0">
            <Field
              label="Product facts · this clone"
              hint="What you have confirmed about the product, one per line (patch on the wearer's left chest; TEXAS has no outline…). The checks take these over what they read from small photos."
            >
              <Textarea rows={5} value={facts} onChange={(e) => setFacts(e.target.value)} className="resize-y text-secondary" />
            </Field>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" disabled={saving !== null} onClick={() => void save('facts', { productFacts: facts, keepForProduct: keep })}>
                Save
              </Button>
              {notes.libraryProduct && (
                <label className="flex items-center gap-1.5 text-caption text-ink-2" title={`What you change here is also changed in Products › ${notes.libraryProduct}.`}>
                  <input type="checkbox" className="accent-[var(--color-accent)]" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
                  Also for this product&apos;s next videos
                </label>
              )}
              <span className={`text-caption ${statusTone('facts')}`}>{status('facts')}</span>
            </div>
          </div>

          {notes.templateId && (
            <div className="min-w-0">
              <Field
                label={<span className="break-words">Template notes · {notes.templateName}</span>}
                hint="What every clone of this template must get right, learned from earlier clones. Shared by all clones of the template."
              >
                <Textarea rows={5} value={tplNotes} onChange={(e) => setTplNotes(e.target.value)} className="resize-y text-secondary" />
              </Field>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={saving !== null} onClick={() => void save('template', { templateNotes: tplNotes })}>
                  Save
                </Button>
                <span className={`text-caption ${statusTone('template')}`}>{status('template')}</span>
              </div>
            </div>
          )}
        </div>

        {notes.templateId && shotNotes.length > 0 && (
          <div>
            <p className="mb-2 text-secondary font-medium text-ink-2">Per shot · template</p>
            <div className="grid gap-3 md:grid-cols-2">
              {shotNotes.map((n, i) => (
                <div key={i} className="min-w-0">
                  <Field label={`Shot ${i + 1}`}>
                    <Textarea
                      rows={3}
                      value={n}
                      onChange={(e) => setShotNotes((list) => list.map((x, k) => (k === i ? e.target.value : x)))}
                      className="resize-y text-secondary"
                    />
                  </Field>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={saving !== null}
                      onClick={() => void save(`shot${i}`, { shot: { index: i, notes: shotNotes[i] } })}
                    >
                      Save
                    </Button>
                    <span className={`text-caption ${statusTone(`shot${i}`)}`}>{status(`shot${i}`)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
