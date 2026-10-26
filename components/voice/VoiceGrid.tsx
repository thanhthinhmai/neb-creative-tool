'use client';

import { useRef, useState } from 'react';
import { VOICES, isVoiceWired } from '@/lib/domain/voices';

/**
 * The voice cards of the VSL wizard, each with its sample: creator voices
 * (ugc-*) first for Social and UGC, narrators first for a VSL.
 */
export function VoiceGrid(props: { value: string | null; onChange: (id: string) => void; creatorsFirst: boolean; disabled?: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const wired = VOICES.filter(isVoiceWired);
  const creators = wired.filter((v) => v.id.startsWith('ugc-'));
  const narrators = wired.filter((v) => !v.id.startsWith('ugc-'));
  const list = props.creatorsFirst ? [...creators, ...narrators] : [...narrators, ...creators];

  function play(id: string, url?: string) {
    const el = audio.current;
    if (!el || !url) return;
    if (playing === id) {
      el.pause();
      setPlaying(null);
      return;
    }
    el.src = url;
    void el
      .play()
      .then(() => setPlaying(id))
      .catch(() => setPlaying(null));
  }

  return (
    <>
      <audio ref={audio} onEnded={() => setPlaying(null)} className="hidden" />
      <div className="grid max-h-[268px] grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-5">
        {list.map((v) => (
          <div
            key={v.id}
            onClick={() => !props.disabled && props.onChange(v.id)}
            title={v.providerName ?? v.name}
            className={`min-w-0 cursor-pointer rounded-control border px-2 py-2.5 text-center transition ${
              props.value === v.id ? 'border-accent bg-accent-soft/40 ring-2 ring-focus' : 'border-line hover:border-line-strong'
            } ${props.disabled ? 'cursor-not-allowed opacity-60' : ''}`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                play(v.id, v.previewUrl);
              }}
              disabled={!v.previewUrl}
              aria-label={playing === v.id ? `Stop ${v.name}` : `Play ${v.name}`}
              className={`mx-auto mb-1 grid size-7 place-items-center rounded-full text-[12px] ${playing === v.id ? 'bg-ink text-white' : 'bg-subtle text-ink-2 hover:bg-line-strong'}`}
            >
              {playing === v.id ? '❚❚' : '▶'}
            </button>
            <span className="block truncate text-[13px] font-medium text-ink">{v.name}</span>
            <span className="block truncate text-[12px] text-ink-3">
              {v.id.startsWith('ugc-') ? 'creator' : v.descriptor} · {v.gender}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
