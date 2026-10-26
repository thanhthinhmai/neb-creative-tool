'use client';

import { useRef, useState } from 'react';
import { Button, Slider } from '@/components/ui';

/**
 * The editor's Music tab: a music bed under the video's own sound — looped to
 * the length, faded in and out, quieter while the voice speaks. It is mixed in
 * at export (lib/render/music.ts), so Export again to hear it in the file.
 */
export function MusicPanel({ runId, musicUrl, volume, onChange }: { runId: string; musicUrl: string | null; volume: number | null; onChange: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(Math.round((volume ?? 0.2) * 100));

  async function send(method: 'POST' | 'PATCH' | 'DELETE', body?: FormData | object) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/editor/${runId}/music`, {
      method,
      ...(body instanceof FormData ? { body } : body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res?.ok) setError(j.error ?? 'Could not change the music.');
    else onChange();
  }

  function upload(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    const form = new FormData();
    form.append('music', f);
    form.append('volume', String(level / 100));
    void send('POST', form);
  }

  return (
    <div className="space-y-3 px-1 text-secondary text-ink-2">
      <p className="text-caption text-ink-3">Music under the voice, quieter while it speaks. Use music you have the rights to. Mixed in when you export.</p>
      <input ref={input} type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/aac" className="hidden" onChange={(e) => upload(e.target.files)} />
      {musicUrl ? (
        <>
          <audio src={musicUrl} controls className="h-9 w-full" />
          <div onPointerUp={() => void send('PATCH', { volume: level / 100 })} onKeyUp={() => void send('PATCH', { volume: level / 100 })}>
            <Slider label="Level under the voice" value={level} min={0} max={100} step={5} disabled={busy} onChange={setLevel} format={(v) => `${v}%`} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
              Replace
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void send('DELETE')}>
              Remove
            </Button>
          </div>
        </>
      ) : (
        <Button size="sm" variant="secondary" className="w-full border-dashed" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Uploading…' : '+ Add music'}
        </Button>
      )}
      {error && <p className="text-caption text-danger">{error}</p>}
    </div>
  );
}
