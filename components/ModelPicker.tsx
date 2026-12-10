'use client';

import { useEffect, useRef, useState } from 'react';

/** A model a run can use for its frames or clips (lib/providers/catalog.ts). */
export interface ModelOption {
  /** "default", or "vendor" / "vendor:model" ("flow:Veo 3.1 - Fast"). */
  id: string;
  label: string;
  detail: string;
  /** default = the environment's; account = a plan signed in on Accounts; api = a key in .env.local. */
  source: 'default' | 'account' | 'api';
  available: boolean;
  /** Why it cannot be picked, when it cannot. */
  hint?: string;
}

/**
 * The image and video models a run can pick (GET /api/image-models and
 * /api/video-models), loaded once for a form.
 */
export function useModelOptions(): { image: ModelOption[]; video: ModelOption[] } {
  const [image, setImage] = useState<ModelOption[]>([]);
  const [video, setVideo] = useState<ModelOption[]>([]);
  useEffect(() => {
    let alive = true;
    const load = (url: string, set: (m: ModelOption[]) => void) =>
      fetch(url, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (alive && j?.models) set(j.models);
        })
        .catch(() => {});
    void load('/api/image-models', setImage);
    void load('/api/video-models', setVideo);
    return () => {
      alive = false;
    };
  }, []);
  return { image, video };
}

/**
 * One list of models to choose from: the environment's default first, then
 * the plans connected on the Accounts page (tagged "Account"), then API keys.
 * An option that is not ready says why (no key, account not open).
 */
export function ModelPicker(props: {
  title: string;
  name: string;
  options: ModelOption[];
  value: string;
  onChange: (id: string) => void;
  /** "list" (default): every option with its detail; "dropdown": a compact select. */
  variant?: 'list' | 'dropdown';
}) {
  if (props.options.length < 2) return null;
  if (props.variant === 'dropdown') return <ModelDropdown {...props} />;
  return (
    <div className="mt-2 rounded-xl border border-black/[0.08] px-4 py-3">
      <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{props.title}</p>
      <div className="grid gap-1.5">
        {props.options.map((m) => (
          <label
            key={m.id}
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[13.5px] ${
              !m.available
                ? 'cursor-not-allowed border-black/[0.06] opacity-45'
                : props.value === m.id
                  ? 'border-black bg-black/[0.02]'
                  : 'border-black/[0.1] hover:border-black/25'
            }`}
          >
            <input
              type="radio"
              name={props.name}
              disabled={!m.available}
              checked={props.value === m.id}
              onChange={() => props.onChange(m.id)}
              className="mt-0.5 accent-[var(--color-accent)]"
            />
            <span className="min-w-0">
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
                {m.id === 'default' ? `Default · ${m.label}` : m.label}
                {m.source === 'account' && (
                  <span className="shrink-0 rounded-full border border-accent-line bg-accent-soft px-1.5 py-px text-[12px] font-medium text-accent">
                    Account
                  </span>
                )}
              </span>
              <span className="block break-words text-caption text-ink-3">{m.available ? m.detail : (m.hint ?? 'Not available')}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** One option drawn as in the list: its name, the Account tag, and its detail (or why it cannot be used). */
function OptionCard({ m }: { m: ModelOption }) {
  return (
    <span className="min-w-0">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
        {m.id === 'default' ? `Default · ${m.label}` : m.label}
        {m.source === 'account' && (
          <span className="shrink-0 rounded-full border border-accent-line bg-accent-soft px-1.5 py-px text-[12px] font-medium text-accent">Account</span>
        )}
      </span>
      <span className="block break-words text-caption text-ink-3">{m.available ? m.detail : (m.hint ?? 'Not available')}</span>
    </span>
  );
}

/**
 * Which models a picker offers: the environment's default and the plans connected
 * on Accounts, and of the models behind an API key only the video keys added for
 * picking (Gemini API · Veo, Google Flow API, Grok API — xAI, Seedvis or a proxy),
 * once a key is there. The same rule for the new-video form, the run's "Next clips
 * with" and a failed check's "Make the next try with".
 */
const KEY_MODELS_SHOWN = /^(gemini:|flowapi:|grok$)/;
export function offeredModel(m: ModelOption): boolean {
  return m.source !== 'api' || (m.available && KEY_MODELS_SHOWN.test(m.id));
}

/**
 * The same choice as a dropdown: the chosen model shown as its card, the
 * others in a panel under it, drawn as in the list (offeredModel).
 */
function ModelDropdown(props: { title: string; name: string; options: ModelOption[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const options = props.options.filter(offeredModel);
  const chosen = options.find((m) => m.id === props.value) ?? options[0];

  // Closes on a click outside it, or on Escape.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  if (!chosen) return null;
  return (
    <div ref={root} className="relative mt-2 rounded-xl border border-black/[0.08] px-4 py-3">
      <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{props.title}</p>
      <button
        type="button"
        name={props.name}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg border border-black bg-black/[0.02] px-3 py-2 text-left text-[13.5px]"
      >
        <OptionCard m={chosen} />
        <span className={`mt-0.5 shrink-0 text-[11.5px] text-ink-3 transition-transform ${open ? 'rotate-180' : ''}`}>▼</span>
      </button>
      {open && (
        <div
          role="listbox"
          className="absolute inset-x-4 top-full z-20 -mt-1 grid max-h-[340px] gap-1.5 overflow-y-auto rounded-xl border border-black/[0.1] bg-white p-1.5 shadow-lg"
        >
          {options.map((m) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={m.id === chosen.id}
              disabled={!m.available}
              onClick={() => {
                props.onChange(m.id);
                setOpen(false);
              }}
              className={`flex items-start rounded-lg border px-3 py-2 text-left text-[13.5px] ${
                !m.available
                  ? 'cursor-not-allowed border-black/[0.06] opacity-45'
                  : m.id === chosen.id
                    ? 'border-black bg-black/[0.02]'
                    : 'cursor-pointer border-black/[0.1] hover:border-black/25'
              }`}
            >
              <OptionCard m={m} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
