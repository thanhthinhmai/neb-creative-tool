'use client';

import { useState } from 'react';
import { offeredModel, useModelOptions } from './ModelPicker';
import { toast } from '@/components/ui';

/**
 * Switch a run's video model between rounds (customer feedback 2026-12-01): clips
 * made from now on — the videos after the frame review, a Regenerate, an auto-fix —
 * use the new one; clips already made are kept. PATCH /api/runs/[id] { videoProvider }.
 */
export function VideoModelSwitch(props: { runId: string; value: string | null; disabled?: boolean; onChanged?: () => void }) {
  const { video } = useModelOptions();
  const [saving, setSaving] = useState(false);
  const value = props.value ?? 'default';
  const options = video.filter((m) => offeredModel(m) || m.id === value);
  if (options.length < 2) return null;
  const known = options.some((m) => m.id === value);
  const change = async (id: string) => {
    if (id === value) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/runs/${props.runId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ videoProvider: id === 'default' ? null : id }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
      toast('Video model switched — clips made from now on use it.');
      props.onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <label className="inline-flex items-center gap-1.5 text-caption text-ink-3">
      <span>Next clips with</span>
      <select
        className="max-w-[240px] rounded-md border border-line bg-white px-1.5 py-0.5 text-caption text-ink"
        value={value}
        disabled={props.disabled || saving}
        onChange={(e) => void change(e.target.value)}
        title="Switch the video model for the clips made from now on; clips already made stay as they are."
      >
        {!known && <option value={value}>{value}</option>}
        {options.map((m) => (
          <option key={m.id} value={m.id} disabled={!m.available}>
            {m.id === 'default' ? `Default · ${m.label}` : m.label}
            {m.available ? '' : ' (not ready)'}
          </option>
        ))}
      </select>
    </label>
  );
}
