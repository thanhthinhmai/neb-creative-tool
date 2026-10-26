'use client';

import { useState } from 'react';

export interface EditableLine {
  start: number;
  end: number;
  ref: string;
  text: string;
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * The reference's lines beside ours, on the reference's times, for the user
 * to read and edit before anything is voiced. A line much longer than the
 * reference's is flagged: it will be read faster, or run into the next one.
 */
export function VoiceLinesEditor(props: {
  lines: EditableLine[];
  disabled?: boolean;
  /** Saves one edited line (on blur). */
  onSave: (index: number, text: string) => void;
}) {
  const [draft, setDraft] = useState<Record<number, string>>({});
  return (
    <ol className="divide-y divide-black/[0.05] rounded-xl border border-black/[0.08]">
      {props.lines.map((l, i) => {
        const value = draft[i] ?? l.text;
        const ratio = words(l.ref) ? words(value) / words(l.ref) : 1;
        return (
          <li key={i} className="grid gap-x-3 gap-y-1 px-3 py-2 md:grid-cols-[64px_1fr_1fr]">
            <span className="pt-1 font-mono text-[12px] text-ink-3">
              {l.start.toFixed(1)}–{l.end.toFixed(1)}s
            </span>
            <span className="pt-1 text-[13.5px] leading-snug text-ink-3" title="What the reference says">
              {l.ref}
            </span>
            <span>
              <textarea
                value={value}
                disabled={props.disabled}
                rows={Math.max(1, Math.ceil(value.length / 48))}
                onChange={(e) => setDraft((d) => ({ ...d, [i]: e.target.value }))}
                onBlur={() => {
                  if (draft[i] != null && draft[i] !== l.text) props.onSave(i, draft[i]);
                }}
                placeholder="(silent here)"
                className="w-full resize-none rounded-md border border-black/[0.1] px-2 py-1 text-[14px] leading-snug outline-none focus:border-black/35 disabled:bg-black/[0.02]"
              />
              {ratio > 1.2 && (
                <span className="block text-[12px] text-amber-700">
                  {words(value)} words where the reference has {words(l.ref)} — it will be read faster or run into the next line.
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
