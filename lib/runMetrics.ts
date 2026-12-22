import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { profilesRoot } from './paths';

/**
 * Where a run's time and its QC tokens go (the owner's ask, 2026-12-18: make
 * frames, clips and QC faster and cheaper without making them worse — which
 * needs numbers before and after each change, not guesses).
 *
 * The worker runs each piece of a run's work inside `withRunStep(runId, step)`:
 * the run itself (start / frames / videos), each job, each auto-fix sweep.
 * Every Claude call made inside one (lib/claudeCode/callLog.ts) is tagged with
 * that run and step, and the step's start and end go to run-steps.jsonl next
 * to the call log. `runMetrics(runId)` adds them up for the run page.
 *
 * Nothing here can fail the work: a line not written is a number missing.
 */

export interface RunStepScope {
  runId: string;
  step: string;
}

const scope = new AsyncLocalStorage<RunStepScope>();

/** The run and step the current code is working for, if any. */
export function currentRunStep(): RunStepScope | undefined {
  return scope.getStore();
}

interface StepEvent {
  at: number;
  runId: string;
  step: string;
  id: string;
  phase: 'start' | 'end';
  ok?: boolean;
}

const MAX_BYTES = 20 * 1024 * 1024;
export const stepLogFile = () => path.join(profilesRoot(), 'run-steps.jsonl');
const oldStepLogFile = () => path.join(profilesRoot(), 'run-steps.old.jsonl');

async function note(ev: StepEvent): Promise<void> {
  try {
    const file = stepLogFile();
    if (((await stat(file).catch(() => null))?.size ?? 0) > MAX_BYTES) await rename(file, oldStepLogFile()).catch(() => {});
    await appendFile(file, `${JSON.stringify(ev)}\n`);
  } catch {
    // Not written: the work itself is unaffected.
  }
}

/** Run `work` as `step` of `runId`: timed, and the Claude calls inside it tagged with both. */
export async function withRunStep<T>(runId: string, step: string, work: () => Promise<T>): Promise<T> {
  const id = randomUUID();
  await note({ at: Date.now(), runId, step, id, phase: 'start' });
  let ok = false;
  try {
    const out = await scope.run({ runId, step }, work);
    ok = true;
    return out;
  } finally {
    await note({ at: Date.now(), runId, step, id, phase: 'end', ok });
  }
}

/** A stage of the run (images, videos…) going to work or finishing, from the orchestrator's setStage. */
export function noteStage(runId: string, stage: string, state: string): void {
  const phase = state === 'working' ? 'start' : state === 'done' || state === 'failed' ? 'end' : null;
  if (phase) void note({ at: Date.now(), runId, step: `stage:${stage}`, id: `stage:${stage}`, phase, ...(phase === 'end' ? { ok: state === 'done' } : {}) });
}

function readLines<T>(files: string[], keep: (r: T) => boolean): T[] {
  const out: T[] = [];
  for (const file of files) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as T;
        if (keep(r)) out.push(r);
      } catch {
        // A line cut short: skipped.
      }
    }
  }
  return out;
}

export interface StepTotal {
  step: string;
  /** How many times it ran (or is running). */
  count: number;
  /** Time spent in it, summed over every time it ran (ms). Overlapping jobs each count. */
  ms: number;
  /** First start and last end, ms since epoch: the stretch of the run it covered. */
  from: number;
  to: number | null;
  failed: number;
}

export interface ClaudeTotal {
  task: string;
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** All four token counts together. */
  tokens: number;
  ms: number;
  images: number;
  failed: number;
}

/** The steps of one run and the Claude calls made for it, added up. */
export function stepTotals(runId: string): StepTotal[] {
  const events = readLines<StepEvent>([oldStepLogFile(), stepLogFile()], (e) => e.runId === runId);
  const open = new Map<string, StepEvent>();
  const totals = new Map<string, StepTotal>();
  const now = Date.now();
  const add = (step: string, start: number, end: number | null, failed: boolean) => {
    const t = totals.get(step) ?? { step, count: 0, ms: 0, from: start, to: end, failed: 0 };
    t.count += 1;
    t.ms += (end ?? now) - start;
    t.from = Math.min(t.from, start);
    t.to = t.to === null || end === null ? null : Math.max(t.to, end);
    if (failed) t.failed += 1;
    totals.set(step, t);
  };
  for (const e of events) {
    if (e.phase === 'start') {
      // A stage that goes back to work (frames redrawn after a stop) counts again from its new start.
      if (!open.has(e.id)) open.set(e.id, e);
    } else {
      const s = open.get(e.id);
      if (!s) continue;
      open.delete(e.id);
      add(e.step, s.at, e.at, e.ok === false);
    }
  }
  // Still running — or cut off by a worker restart: counted up to now only if recent.
  for (const s of open.values()) if (now - s.at < 6 * 3600_000) add(s.step, s.at, null, false);
  return [...totals.values()].sort((a, b) => a.from - b.from);
}

interface CallLine {
  at: number;
  task: string;
  ms: number;
  ok: boolean;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  images: number;
  runId?: string;
}

export function claudeTotals(runId: string, files: string[]): ClaudeTotal[] {
  const calls = readLines<CallLine>(files, (c) => c.runId === runId);
  const totals = new Map<string, ClaudeTotal>();
  for (const c of calls) {
    const t = totals.get(c.task) ?? { task: c.task, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, ms: 0, images: 0, failed: 0 };
    t.calls += 1;
    t.input += c.input;
    t.output += c.output;
    t.cacheRead += c.cacheRead;
    t.cacheWrite += c.cacheWrite;
    t.tokens += c.input + c.output + c.cacheRead + c.cacheWrite;
    t.ms += c.ms;
    t.images += c.images ?? 0;
    if (!c.ok) t.failed += 1;
    totals.set(c.task, t);
  }
  return [...totals.values()].sort((a, b) => b.tokens - a.tokens);
}
