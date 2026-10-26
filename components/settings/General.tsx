'use client';

import { useEffect, useState } from 'react';
import { Button, Card, CardHeader, Notice, Select, toast } from '@/components/ui';
import { Details } from '../accounts/parts';

interface Option {
  value: string;
  label: string;
  detail: string;
}

interface Setting {
  name: string;
  label: string;
  about: string;
  options: Option[];
  value: string;
  source: 'here' | 'env' | 'runtime' | 'default';
  envValue: string | null;
}

const SOURCE: Record<Setting['source'], string> = {
  here: 'set here',
  env: 'start-up default',
  runtime: 'set at start-up',
  default: 'default',
};

const SOURCE_TITLE: Record<Setting['source'], string> = {
  here: 'Chosen on this page',
  env: 'From the app’s start-up file (.env.local)',
  runtime: 'Set by the process that started the app: it wins over this page',
  default: 'Nothing chosen: the built-in default',
};

/**
 * Settings › General: which services generate by default. A choice here wins
 * over .env.local and is read on every job, so the app and the worker follow
 * it without a restart. Runs that pick their own model keep their pick.
 */
export function GeneralSection() {
  const [settings, setSettings] = useState<Setting[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);


  useEffect(() => {
    let alive = true;
    void fetch('/api/settings/general', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setSettings(j.settings))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function save(name: string, value: string | null, label: string) {
    setBusy(name);
    setError(null);

    const res = await fetch('/api/settings/general', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, value }),
    }).catch(() => null);
    const j = res ? await res.json().catch(() => ({})) : {};
    setBusy(null);
    if (!res?.ok) {
      setError(j.error ?? 'Could not save.');
      return;
    }
    setSettings(j.settings);
    toast(value === null ? `${label}: back to the default.` : `${label} saved — the next job uses it.`, { tone: 'success' });
  }

  if (!settings) return <p className="text-body text-ink-3">Reading…</p>;
  const mockOn = settings.some((s) => s.value === 'mock');
  return (
    <Card padded={false}>
      <div className="px-5 pt-5 lg:px-6 lg:pt-6">
        <CardHeader
          title="Default services"
          description="Used when a run does not pick its own. A change here takes effect from the next job — no restart needed."
        />
        {(mockOn || error) && (
          <div className="mb-4 space-y-2">
            {mockOn && <Notice tone="warn">A placeholder (test) service is in use: those steps make grey frames, silent timings or empty clips instead of real ones.</Notice>}
            {error && <Notice tone="danger">{error}</Notice>}
          </div>
        )}
      </div>

      <ul className="divide-y divide-line border-t border-line">
        {settings.map((s) => {
          const current = s.options.find((o) => o.value === s.value);
          return (
            <li key={s.name} className="grid gap-3 px-5 py-4 sm:grid-cols-[minmax(0,1fr)_260px] sm:items-start lg:px-6">
              <div className="min-w-0">
                <p className="text-subsection text-ink">{s.label}</p>
                <p className="mt-0.5 text-[13px] text-ink-3">{s.about}</p>
                <p className="mt-1 text-[13px] text-ink-3">
                  {current ? current.detail : `"${s.value}" is not a known choice`}
                  {' · '}
                  <span className={s.source === 'here' ? 'text-accent-hover' : ''} title={SOURCE_TITLE[s.source]}>
                    {SOURCE[s.source]}
                  </span>
                </p>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Select
                  controlSize="sm"
                  disabled={busy === s.name || s.source === 'runtime'}
                  value={s.value}
                  onChange={(e) => void save(s.name, e.target.value, s.label)}
                  aria-label={s.label}
                  className="w-full truncate"
                  title={s.source === 'runtime' ? 'Set when the app was started: it wins over this page' : (current?.label ?? s.value)}
                >
                  {!current && <option value={s.value}>{s.value}</option>}
                  {s.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
                {s.source === 'here' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="-ml-2"
                    disabled={busy === s.name}
                    onClick={() => void save(s.name, null, s.label)}
                    title={s.envValue ? `Go back to the start-up setting (${s.envValue})` : 'Go back to the start-up setting'}
                  >
                    Reset to default
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="border-t border-line px-5 py-3 lg:px-6">
        <Details summary="Where these come from">
          <p>A choice here wins over the app’s start-up file (.env.local) and is read on every job, so the app and the worker follow it without a restart.</p>
          <p>Test switches (MOCK_MEDIA, MOCK_FAST) and the old all-in-one MEDIA_PROVIDERS stay in that file.</p>
        </Details>
      </div>
    </Card>
  );
}
