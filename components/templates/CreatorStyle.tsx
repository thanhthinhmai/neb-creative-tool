'use client';

import { useEffect, useState } from 'react';
import { Button, Spinner } from '@/components/ui';

interface Trait {
  name: string;
  verdict: 'steady' | 'varies';
  summary: string;
}

const START = '[creator style]';
const END = '[/creator style]';

/** Put a creator-style block into notes, replacing an earlier one. */
export function withStyleBlock(notes: string, block: string): string {
  const i = notes.indexOf(START);
  const j = notes.indexOf(END);
  const rest = (i >= 0 && j > i ? notes.slice(0, i) + notes.slice(j + END.length) : notes).trim();
  return [rest, `${START}\n${block}\n${END}`].filter(Boolean).join('\n\n');
}

/**
 * Compare 3–5 clones of one creator's videos (POST /api/social/creator-style):
 * what stays the same in every video goes into the template's QC notes.
 */
export function CreatorStyle({ onNotes }: { onNotes: (block: string) => void }) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string; ready: boolean }[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ traits: Trait[]; notes: string } | null>(null);

  useEffect(() => {
    if (!open || projects) return;
    void fetch('/api/social')
      .then((r) => r.json())
      .then((j: { projects?: { id: string; name: string; analysis?: { detected?: unknown[] } | null }[] }) =>
        setProjects((j.projects ?? []).map((p) => ({ id: p.id, name: p.name, ready: Boolean(p.analysis?.detected?.length) }))),
      )
      .catch(() => setProjects([]));
  }, [open, projects]);

  async function compare() {
    setBusy(true);
    setError(null);
    setResult(null);
    const res = await fetch('/api/social/creator-style', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectIds: picked }) }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not compare.');
    else setResult(j);
  }

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-[14px] font-medium text-accent hover:underline">
        Add a creator&apos;s style from 3–5 of their videos →
      </button>
    );
  return (
    <div className="rounded-lg border border-line p-3">
      <p className="text-[13.5px] text-ink-2">Tick 3–5 clones whose reference videos come from the same creator. What stays the same in all of them is added to the QC notes.</p>
      {!projects ? (
        <Spinner />
      ) : (
        <ul className="mt-2 max-h-48 overflow-y-auto">
          {projects.map((p) => (
            <li key={p.id}>
              <label className={`flex items-center gap-2 py-0.5 text-[13.5px] ${p.ready ? 'text-ink-2' : 'text-ink-3'}`}>
                <input
                  type="checkbox"
                  disabled={!p.ready || (!picked.includes(p.id) && picked.length >= 5)}
                  checked={picked.includes(p.id)}
                  onChange={(e) => setPicked((xs) => (e.target.checked ? [...xs, p.id] : xs.filter((x) => x !== p.id)))}
                />
                <span className="truncate">{p.name}{p.ready ? '' : ' (not analysed)'}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex items-center gap-2">
        <Button variant="secondary" size="sm" disabled={picked.length < 3 || picked.length > 5 || busy} onClick={() => void compare()}>
          {busy ? 'Comparing…' : `Compare ${picked.length || ''}`.trim()}
        </Button>
        {result && (
          <Button variant="primary" size="sm" onClick={() => onNotes(result.notes)}>
            Add to QC notes
          </Button>
        )}
      </div>
      {error && <p className="mt-2 text-[13.5px] text-danger">{error}</p>}
      {result && (
        <ul className="mt-2 space-y-0.5 text-[13.5px]">
          {result.traits.map((t) => (
            <li key={t.name} className={t.verdict === 'steady' ? 'text-ink' : 'text-ink-3'}>
              <b className="font-medium">{t.verdict === 'steady' ? 'Steady' : 'Varies'}</b> · {t.summary}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
