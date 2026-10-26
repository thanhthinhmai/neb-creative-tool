'use client';

import { useRef, useState } from 'react';
import { VOICES, isVoiceWired } from '@/lib/domain/voices';

/**
 * A voice from the catalogue, with its sample: the UGC creator voices first
 * (what a clone of a creator ad needs), then the narrators.
 */
export function VoiceSelect(props: { value: string | null; onChange: (id: string) => void; disabled?: boolean }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const voices = VOICES.filter(isVoiceWired);
  const ugc = voices.filter((v) => v.id.startsWith('ugc-'));
  const rest = voices.filter((v) => !v.id.startsWith('ugc-'));
  const current = voices.find((v) => v.id === props.value);

  function toggle() {
    const el = audio.current;
    if (!el || !current?.previewUrl) return;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    el.src = current.previewUrl;
    void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  }

  const label = (v: (typeof voices)[number]) =>
    `${v.name}${v.providerName ? ` — ${v.providerName.split(/\s[-–]\s/).slice(1).join(' ').slice(0, 40)}` : ` — ${v.descriptor}`}`;

  return (
    <div className="flex items-center gap-1.5">
      <audio ref={audio} onEnded={() => setPlaying(false)} className="hidden" />
      <select
        disabled={props.disabled}
        value={props.value ?? ''}
        onChange={(e) => {
          audio.current?.pause();
          setPlaying(false);
          props.onChange(e.target.value);
        }}
        className="min-w-0 max-w-[280px] rounded-lg border border-black/[0.12] bg-white px-2 py-1.5 text-[13.5px]"
      >
        {!current && <option value="">Pick a voice…</option>}
        <optgroup label="Creator voices (UGC)">
          {ugc.map((v) => (
            <option key={v.id} value={v.id}>{label(v)}</option>
          ))}
        </optgroup>
        <optgroup label="Narrators">
          {rest.map((v) => (
            <option key={v.id} value={v.id}>{label(v)}</option>
          ))}
        </optgroup>
      </select>
      <button
        type="button"
        onClick={toggle}
        disabled={!current?.previewUrl}
        title="Play the voice's sample"
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-black/[0.06] text-[11.5px] hover:bg-black/15 disabled:opacity-40"
      >
        {playing ? '❚❚' : '▶'}
      </button>
    </div>
  );
}
