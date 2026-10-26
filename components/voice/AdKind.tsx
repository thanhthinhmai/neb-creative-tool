'use client';

/** The kinds of ad a reference video is turned into: the user's choice, which sets defaults (voice, register). */
export const AD_KIND_OPTIONS = [
  { id: 'social', label: 'Social', detail: 'Short reel, on-screen text, the reference’s sound or a new voice' },
  { id: 'ugc', label: 'UGC', detail: 'A creator talking to camera — a young creator voice reads the new lines' },
  { id: 'vsl', label: 'VSL', detail: 'A longer sales video — a narrator voice reads the new lines' },
] as const;
export type AdKindId = (typeof AD_KIND_OPTIONS)[number]['id'];

export function AdKindPicker(props: { value: string; onChange: (kind: AdKindId) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Kind of ad" className="grid gap-2 sm:grid-cols-3">
      {AD_KIND_OPTIONS.map((k) => (
        <button
          key={k.id}
          type="button"
          disabled={props.disabled}
          onClick={() => props.onChange(k.id)}
          title={k.detail}
          role="radio"
          aria-checked={props.value === k.id}
          className={`min-w-0 rounded-control border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            props.value === k.id ? 'border-accent-line bg-accent-soft' : 'border-line-strong bg-surface hover:bg-subtle'
          }`}
        >
          <span className={`block text-secondary font-semibold ${props.value === k.id ? 'text-accent' : 'text-ink'}`}>{k.label}</span>
          <span className="mt-0.5 block break-words text-caption leading-snug text-ink-3">{k.detail}</span>
        </button>
      ))}
    </div>
  );
}
