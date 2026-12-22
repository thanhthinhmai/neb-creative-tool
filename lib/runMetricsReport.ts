import { eq } from 'drizzle-orm';
import { db } from './db';
import { jobs, runs } from './db/schema';
import { callLogFile, oldLogFile } from './claudeCode/callLog';
import { claudeTotals, stepTotals, type ClaudeTotal, type StepTotal } from './runMetrics';

export interface JobTotal {
  /** "regenerate_segment:video_only", "regenerate_segment:frame_only", "render_export"… */
  kind: string;
  count: number;
  done: number;
  failed: number;
  cancelled: number;
  /** Time from start to end, summed over the jobs that ran (ms). */
  ms: number;
}

export interface RunMetrics {
  runId: string;
  createdAt: string | null;
  finishedAt: string | null;
  /** From the run's creation to its last step's end (or now while running), ms. */
  wallMs: number | null;
  steps: StepTotal[];
  jobs: JobTotal[];
  claude: ClaudeTotal[];
  claudeTotal: Omit<ClaudeTotal, 'task'>;
}

/** The run's steps, jobs and Claude calls, added up (lib/runMetrics.ts). */
export async function runMetrics(runId: string): Promise<RunMetrics> {
  const [run] = await db.select({ createdAt: runs.createdAt, finishedAt: runs.finishedAt }).from(runs).where(eq(runs.id, runId));
  const rows = await db.select({ kind: jobs.kind, status: jobs.status, payload: jobs.payload, startedAt: jobs.startedAt, finishedAt: jobs.finishedAt }).from(jobs).where(eq(jobs.runId, runId));
  const byKind = new Map<string, JobTotal>();
  for (const j of rows) {
    const p = j.payload ?? {};
    const kind = `${j.kind}${p.frameOnly === true ? ':frame_only' : typeof p.mode === 'string' ? `:${p.mode}` : ''}`;
    const t = byKind.get(kind) ?? { kind, count: 0, done: 0, failed: 0, cancelled: 0, ms: 0 };
    t.count += 1;
    if (j.status === 'done') t.done += 1;
    else if (j.status === 'failed') t.failed += 1;
    else if (j.status === 'cancelled') t.cancelled += 1;
    if (j.startedAt && j.finishedAt) t.ms += j.finishedAt.getTime() - j.startedAt.getTime();
    byKind.set(kind, t);
  }
  const steps = stepTotals(runId);
  const claude = claudeTotals(runId, [oldLogFile(), callLogFile()]);
  const claudeTotal = claude.reduce(
    (a, c) => ({
      calls: a.calls + c.calls,
      input: a.input + c.input,
      output: a.output + c.output,
      cacheRead: a.cacheRead + c.cacheRead,
      cacheWrite: a.cacheWrite + c.cacheWrite,
      tokens: a.tokens + c.tokens,
      ms: a.ms + c.ms,
      images: a.images + c.images,
      failed: a.failed + c.failed,
    }),
    { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, ms: 0, images: 0, failed: 0 },
  );
  const lastEnd = Math.max(0, ...steps.map((s) => s.to ?? Date.now()), ...rows.map((j) => j.finishedAt?.getTime() ?? 0));
  const start = run?.createdAt?.getTime() ?? null;
  return {
    runId,
    createdAt: run?.createdAt?.toISOString() ?? null,
    finishedAt: run?.finishedAt?.toISOString() ?? null,
    wallMs: start && lastEnd ? Math.max(0, lastEnd - start) : null,
    steps,
    jobs: [...byKind.values()].sort((a, b) => b.ms - a.ms),
    claude,
    claudeTotal,
  };
}
