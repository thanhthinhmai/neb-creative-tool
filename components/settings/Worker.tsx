'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, List, Notice, toast, type Tone } from '@/components/ui';

interface WorkerRow {
  id: string;
  role: string;
  busyWith: string | null;
  beatAt: string;
}

interface JobRow {
  id: string;
  kind: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  error: string | null;
  runId: string | null;
  runName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface State {
  /** The desktop app runs the worker itself (and can restart it); elsewhere it runs in a terminal. */
  desktop?: boolean;
  workers: WorkerRow[];
  queue: { runsQueued: number; runsApproved: number; jobsQueued: number; jobsRunning: number };
  jobs: JobRow[];
}

const TONE: Record<JobRow['status'], Tone> = {
  queued: 'neutral',
  running: 'accent',
  done: 'success',
  failed: 'danger',
  cancelled: 'neutral',
};

const KIND: Record<string, string> = { regenerate_segment: 'Regenerate shot', create_clip: 'Make clip', render_export: 'Export' };

function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(iso).toLocaleString();
}

/**
 * Settings › Worker: is a worker running, what is it on, what
 * waits, and the latest jobs. Read every 5 seconds while open. On desktop the
 * app runs the worker and Restart stops an idle one (the app starts it again);
 * elsewhere starting and stopping it stays in the terminal.
 */
export function WorkerSection() {
  const [state, setState] = useState<State | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/settings/worker', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!alive) return;
          setFailed(!j);
          if (j) setState(j);
          setNow(Date.now());
        })
        .catch(() => alive && setFailed(true));
    void load();
    const t = setInterval(load, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (!state) return failed ? <Notice tone="danger">Could not read the worker status.</Notice> : <p className="text-body text-ink-3">Reading…</p>;
  const { workers, queue, jobs, desktop } = state;
  const waiting = queue.runsQueued + queue.runsApproved + queue.jobsQueued;
  const busy = workers.some((w) => w.busyWith);

  async function restart() {
    setRestarting(true);
    try {
      const r = await fetch('/api/settings/worker', { method: 'POST' });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) toast(j.error ?? 'Could not restart the worker.', { tone: 'error' });
      else toast('Worker restarting: it is back in a few seconds.', { tone: 'success' });
    } finally {
      setRestarting(false);
    }
  }
  const stat = (n: number, label: string) => (
    <div className="min-w-0 rounded-control border border-line px-3 py-2.5">
      <p className="text-[20px] font-semibold tabular-nums text-ink">{n}</p>
      <p className="text-[13px] text-ink-3">{label}</p>
    </div>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Status"
          description={
            desktop
              ? 'Read every 5 seconds. The app runs the worker and starts it again if it stops. Restart it after a restore so it reads the restored sign-ins.'
              : 'Read every 5 seconds. Starting and stopping the worker stays in the terminal.'
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {workers.length ? (
                <Badge tone="success" pulse={busy}>
                  {busy ? 'Running · busy' : 'Running · idle'}
                </Badge>
              ) : (
                <Badge tone={waiting ? 'danger' : 'warn'}>Not running</Badge>
              )}
              {desktop && workers.length > 0 && (
                <Button size="sm" onClick={restart} disabled={busy || restarting} title={busy ? 'Busy: restart it when it is idle' : undefined}>
                  {restarting ? 'Restarting…' : 'Restart'}
                </Button>
              )}
            </div>
          }
        />
        {!workers.length ? (
          <Notice tone={waiting ? 'danger' : 'warn'} title="No worker running">
            {waiting ? `${waiting} item${waiting === 1 ? '' : 's'} wait and will not move until one runs. ` : ''}
            {desktop ? (
              'The app starts it again within a few seconds. If it stays stopped, quit and reopen the app; logs/worker.log in the data folder says why.'
            ) : (
              <>
                Start it in a terminal in the project folder:{' '}
                <code className="rounded bg-surface/70 px-1 font-mono text-[13px]">npm run worker</code>
              </>
            )}
          </Notice>
        ) : (
          <List bordered>
            {workers.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13.5px]">
                <span className="inline-block size-2 shrink-0 rounded-full bg-success" aria-hidden />
                <span className="font-medium text-ink" title={`Worker ${w.id}`}>
                  {w.role}
                </span>
                <span className="min-w-0 flex-1 basis-[160px] break-words text-ink-2">{w.busyWith ? `working on ${w.busyWith}` : 'idle'}</span>
                <span className="text-[13px] text-ink-3">last beat {ago(w.beatAt, now)}</span>
              </li>
            ))}
          </List>
        )}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stat(queue.runsQueued, 'videos queued')}
          {stat(queue.runsApproved, 'approved, waiting')}
          {stat(queue.jobsQueued, 'jobs queued')}
          {stat(queue.jobsRunning, 'jobs running')}
        </div>
      </Card>

      <Card padded={false}>
        <div className="px-5 pt-5 lg:px-6 lg:pt-6">
          <CardHeader title="Latest jobs" />
        </div>
        {!jobs.length ? (
          <p className="px-5 pb-5 text-body text-ink-3 lg:px-6">No jobs yet.</p>
        ) : (
          <List className="border-t border-line">
            {jobs.map((j) => (
              <JobItem key={j.id} job={j} now={now} />
            ))}
          </List>
        )}
      </Card>
    </div>
  );
}

/** One job: status, kind, the video it belongs to, when; a failed job's error clamped with a Details toggle. */
function JobItem({ job: j, now }: { job: JobRow; now: number }) {
  const [open, setOpen] = useState(false);
  const long = (j.error?.length ?? 0) > 140;
  return (
    <li className="px-5 py-3 text-[13.5px] lg:px-6">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone={TONE[j.status]} pulse={j.status === 'running'}>
          {j.status}
        </Badge>
        <span className="font-medium text-ink">{KIND[j.kind] ?? j.kind}</span>
        {j.runId && (
          <a href={`/runs/${j.runId}`} className="min-w-0 max-w-full flex-1 basis-[120px] truncate text-ink-2 hover:underline" title={j.runName ?? 'video'}>
            {j.runName ?? 'video'}
          </a>
        )}
        <span className="ml-auto shrink-0 text-[13px] text-ink-3">{ago(j.finishedAt ?? j.startedAt ?? j.createdAt, now)}</span>
      </div>
      {j.error && (
        <div className="mt-1.5">
          <p className={`break-words text-[13px] text-danger ${open ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>{j.error}</p>
          {long && (
            <button type="button" onClick={() => setOpen((o) => !o)} className="mt-0.5 text-[13px] text-ink-3 underline-offset-2 hover:text-ink hover:underline" aria-expanded={open}>
              {open ? 'Less' : 'Details'}
            </button>
          )}
        </div>
      )}
    </li>
  );
}
