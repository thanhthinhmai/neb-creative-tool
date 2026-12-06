'use client';

import { useState } from 'react';
import { Button, Input, Spinner } from '@/components/ui';

interface Video {
  id: string;
  url: string;
  title: string;
  views: number | null;
  durationS: number | null;
  score: number | null;
  outlier: boolean;
}

const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n));

/**
 * Find a reference by views (POST /api/social/discover): a channel's latest videos,
 * best against its usual views first. Picking one fills the reference link.
 */
export function FindByViews({ onPick }: { onPick: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ medianViews: number | null; videos: Video[] } | null>(null);

  async function scan() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/social/discover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: channel.trim() }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? 'The list could not be read.');
      setResult(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-2 inline-flex items-center gap-1 text-[14px] font-medium text-accent hover:underline">
        Find a reference by views — scan a channel →
      </button>
    );
  return (
    <div className="mt-3 rounded-lg border border-line p-3">
      <p className="text-[13.5px] text-ink-2">Paste a channel or profile link. Its latest videos are listed, the ones that did far more views than usual first.</p>
      <div className="mt-2 flex gap-2">
        <Input value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="https://www.tiktok.com/@brand" className="min-w-0 flex-1" onKeyDown={(e) => e.key === 'Enter' && channel.trim() && !busy && scan()} />
        <Button variant="secondary" disabled={!channel.trim() || busy} onClick={scan}>
          {busy ? <Spinner /> : 'Scan'}
        </Button>
      </div>
      {error && <p className="mt-2 text-[13.5px] text-danger">{error}</p>}
      {result && (
        <div className="mt-2">
          <p className="text-caption text-ink-3">{result.videos.length} videos · usual views {result.medianViews != null ? short(result.medianViews) : '—'}</p>
          <ul className="mt-1 max-h-72 divide-y divide-line overflow-y-auto">
            {result.videos.map((v) => (
              <li key={v.id} className="flex items-center gap-2 py-1.5">
                <span className={`w-14 shrink-0 text-right text-[13.5px] font-medium ${v.outlier ? 'text-accent' : 'text-ink-3'}`} title="Views ÷ the channel's usual views">
                  {v.score != null ? `${v.score}×` : '—'}
                </span>
                <span className="w-14 shrink-0 text-right text-caption text-ink-3">{v.views != null ? short(v.views) : ''}</span>
                <a href={v.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-[13.5px] text-ink-2 hover:underline" title={v.title}>
                  {v.title || v.url}
                </a>
                <Button variant="secondary" size="sm" onClick={() => onPick(v.url)}>
                  Use
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
