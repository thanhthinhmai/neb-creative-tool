'use client';

import { useState } from 'react';
import { DEFAULT_SIZES, SIZES, sizeOf } from '@/lib/static/compose';
import { LANGUAGES } from '@/lib/static/language';
import { Button, cx, Input, Select } from '@/components/ui';

/**
 * Which sizes an ad is rendered at: the four Meta ones by default, plus
 * Pinterest, Google Display and custom sizes (WxH). Strip banners (728×90,
 * 320×50, 160×600) use a simple photo + headline + button layout.
 */
export function SizePicker({ value, onChange, disabled }: { value: string[] | null; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const picked = value?.length ? value : DEFAULT_SIZES;
  const [w, setW] = useState('');
  const [h, setH] = useState('');
  const customs = picked.filter((id) => id.startsWith('custom:'));
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    if (next.length) onChange(next);
  };
  const addCustom = () => {
    const id = `custom:${Number(w)}x${Number(h)}`;
    if (!sizeOf(id)) return;
    if (!picked.includes(id)) onChange([...picked, id]);
    setW('');
    setH('');
  };
  const groups = [...new Set(SIZES.map((s) => s.group))];
  const chip = (on: boolean) =>
    cx(
      'inline-flex h-8 items-center gap-1 rounded-full border px-3 text-[13px] transition-colors disabled:opacity-45',
      on ? 'border-accent-line bg-accent-soft font-medium text-violet-800' : 'border-line-strong bg-surface text-ink-2 hover:bg-subtle',
    );
  return (
    <div className="space-y-3">
      {groups.map((g) => (
        <div key={g} className="flex flex-col gap-1.5 sm:flex-row sm:items-start">
          <span className="shrink-0 pt-1.5 text-caption font-normal text-ink-3 sm:w-[112px]">{g}</span>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {SIZES.filter((s) => s.group === g).map((s) => (
              <button key={s.id} type="button" disabled={disabled} aria-pressed={picked.includes(s.id)} onClick={() => toggle(s.id)} className={chip(picked.includes(s.id))} title={`${s.w}×${s.h}`}>
                {s.label}
                {!s.id.includes('x') && <span className="tabular-nums text-ink-3">{s.id}</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start">
        <span className="shrink-0 pt-1.5 text-caption font-normal text-ink-3 sm:w-[112px]">Custom</span>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {customs.map((id) => (
            <button key={id} type="button" disabled={disabled} onClick={() => toggle(id)} className={chip(true)} title="Remove this size">
              <span className="tabular-nums">
                {sizeOf(id)?.w}×{sizeOf(id)?.h}
              </span>
              <span aria-hidden>×</span>
            </button>
          ))}
          <Input controlSize="sm" value={w} onChange={(e) => setW(e.target.value.replace(/\D/g, ''))} placeholder="W" aria-label="Custom width" disabled={disabled} className="w-[72px]" />
          <span className="text-ink-3">×</span>
          <Input controlSize="sm" value={h} onChange={(e) => setH(e.target.value.replace(/\D/g, ''))} placeholder="H" aria-label="Custom height" disabled={disabled} className="w-[72px]" />
          <Button size="sm" disabled={disabled || !sizeOf(`custom:${Number(w)}x${Number(h)}`)} onClick={addCustom}>
            Add
          </Button>
          <span className="text-caption font-normal text-ink-3">100–4000 px</span>
        </div>
      </div>
    </div>
  );
}

/** The language the ad's words are written in. */
export function LanguageSelect({ value, onChange, disabled }: { value: string | null; onChange: (id: string) => void; disabled?: boolean }) {
  return (
    <Select
      controlSize="sm"
      value={value ?? 'en'}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Language of the words"
      title="The language the ad's words are written in"
      className="w-[160px]"
    >
      {LANGUAGES.map((l) => (
        <option key={l.id} value={l.id}>
          {l.name}
        </option>
      ))}
    </Select>
  );
}
