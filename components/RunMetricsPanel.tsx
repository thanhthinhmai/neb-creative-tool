'use client';

import { useCallback, useState } from 'react';
import { Button } from '@/components/ui';
import type { RunMetrics } from '@/lib/runMetricsReport';

/** "run:start" → "Video: analysis to frames"… — the names the worker gives its steps (lib/runMetrics.ts). */
const STEP_LABEL: Record<string, string> = {
  'run:start': 'Video: first pass (to frame review)',
  'run:frames': 'Video: frames',
  'run:videos': 'Video: clips',
  'stage:images': 'Stage · frames',
  'stage:videos': 'Stage · clips',
  'stage:editor': 'Stage · editor',
  autofix: 'Autopilot sweeps (incl. QC agent)',
};

const JOB_LABEL: Record<string, string> = {
  'regenerate_segment:frame_only': 'Frame redraws',
  'regenerate_segment:video_only': 'Clip remakes',
  'regenerate_segment:frame_and_video': 'Frame + clip remakes',
  render_export: 'Exports',
  create_clip: 'Clips added',
};

function label(map: Record<string, string>, key: string): string {
  const k = key.replace(/^job:/, '');
  return map[key] ?? map[k] ?? k;
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/**
 * Where this video's time and its Claude tokens went: the worker's steps, the
 * jobs by kind and the Claude calls by task (GET /api/runs/{id}/metrics).
 * Read when opened; free.
 */
export function RunMetricsPanel({ runId }: { runId: string }) {
  const [m, setM] = useState<RunMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    const res = await fetch(`/api/runs/${runId}/metrics`, { cache: 'no-store' }).catch(() => null);
    setLoading(false);
    if (!res?.ok) return setFailed(true);
    setM((await res.json()) as RunMetrics);
  }, [runId]);

  return (
    <details
      className="group mt-6 rounded-card border border-line bg-surface"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && !m && !loading) void load();
      }}
    >
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-subsection text-ink">Time &amp; QC tokens</span>
          <span className="block text-secondary text-ink-3">Where this video&apos;s time went, and how many Claude tokens its checks used.</span>
        </span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="mt-1 shrink-0 text-ink-3 transition-transform group-open:rotate-180">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>

      <div className="space-y-5 border-t border-line px-5 py-4 text-secondary">
        <div className="flex flex-wrap items-center gap-3">
          {m?.wallMs != null && (
            <span className="text-ink">
              Start to last step: <strong>{duration(m.wallMs)}</strong>
            </span>
          )}
          {m && (
            <span className="text-ink">
              Claude: <strong>{tokens(m.claudeTotal.tokens)}</strong> tokens in {m.claudeTotal.calls} calls
            </span>
          )}
          <Button size="sm" variant="secondary" disabled={loading} onClick={() => void load()}>
            {loading ? 'Reading…' : 'Refresh'}
          </Button>
          {failed && <span className="text-danger">Could not read the numbers.</span>}
        </div>

        {m && (
          <>
            <Table
              title="Steps"
              empty="No steps recorded — videos made before this was added show their jobs only."
              head={['Step', 'Times', 'Time']}
              rows={m.steps.map((s) => [label(STEP_LABEL, s.step) + (s.to === null ? ' (running)' : ''), String(s.count) + (s.failed ? ` · ${s.failed} failed` : ''), duration(s.ms)])}
            />
            <Table
              title="Jobs"
              empty="No jobs."
              head={['Kind', 'Done / failed / stopped', 'Time (summed)']}
              rows={m.jobs.map((j) => [label(JOB_LABEL, j.kind), `${j.done} / ${j.failed} / ${j.cancelled}`, duration(j.ms)])}
            />
            <Table
              title="Claude calls"
              empty="No Claude calls recorded for this video."
              head={['Task', 'Calls', 'Tokens (in / out / cache)', 'Images', 'Time (summed)']}
              rows={m.claude.map((c) => [
                c.task + (c.failed ? ` · ${c.failed} failed` : ''),
                String(c.calls),
                `${tokens(c.tokens)} (${tokens(c.input)} / ${tokens(c.output)} / ${tokens(c.cacheRead + c.cacheWrite)})`,
                String(c.images),
                duration(c.ms),
              ])}
            />
          </>
        )}
      </div>
    </details>
  );
}

function Table({ title, head, rows, empty }: { title: string; head: string[]; rows: string[][]; empty: string }) {
  return (
    <div>
      <div className="mb-1 font-medium text-ink-2">{title}</div>
      {rows.length === 0 ? (
        <p className="text-ink-3">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-caption text-ink-3">
              <tr>
                {head.map((h) => (
                  <th key={h} className="py-1 pr-4 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  {r.map((c, j) => (
                    <td key={j} className={`py-1 pr-4 ${j === 0 ? 'text-ink' : 'tabular-nums text-ink-2'}`}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
