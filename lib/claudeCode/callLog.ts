import { appendFile, rename, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { profilesRoot } from '../paths';
import { currentRunStep } from '../runMetrics';

/**
 * One line per Claude call of the app (planner, analysis, QC, copy…), on the
 * Claude plan or the API key: which task, model and effort, how many tokens it
 * took and how long. Read with `npx tsx scripts/claude-calls.ts` to see which
 * task uses up the plan's windows.
 *
 * Kept next to the browser profiles as claude-calls.jsonl; past 20 MB it is
 * moved to claude-calls.old.jsonl (the one before that is dropped).
 */

export interface ClaudeCallRecord {
  at: number;
  /** What the call is for: "qc-clip", "analyze", "copy"… */
  task: string;
  via: 'plan' | 'api';
  model: string;
  effort: string | null;
  /** The plan account (claude:<slot>) that answered; null on the API key. */
  slot: number | null;
  ms: number;
  ok: boolean;
  error?: string;
  /** The main model's tokens. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Tokens of the side calls Claude Code makes on other models (a small Haiku call each time). */
  side?: number;
  /** Claude Code's own list-price figure for the call (all models), when on the plan. */
  usd?: number | null;
  images: number;
  /** The run and step it was made for (lib/runMetrics.ts), when made inside the worker's work on one. */
  runId?: string;
  step?: string;
}

const MAX_BYTES = 20 * 1024 * 1024;

export const callLogFile = () => path.join(profilesRoot(), 'claude-calls.jsonl');
export const oldLogFile = () => path.join(profilesRoot(), 'claude-calls.old.jsonl');

/** Append one call; never throws (the log must not fail a call). */
export async function logClaudeCall(rec: ClaudeCallRecord): Promise<void> {
  try {
    const file = callLogFile();
    if (((await stat(file).catch(() => null))?.size ?? 0) > MAX_BYTES) await rename(file, oldLogFile()).catch(() => {});
    const run = currentRunStep();
    await appendFile(file, `${JSON.stringify(run && !rec.runId ? { ...rec, runId: run.runId, step: run.step } : rec)}\n`);
  } catch {
    // Not written: the call itself is unaffected.
  }
}

/** Every call logged since `since` (ms), oldest first. */
export function readClaudeCalls(since = 0): ClaudeCallRecord[] {
  const out: ClaudeCallRecord[] = [];
  for (const file of [oldLogFile(), callLogFile()]) {
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as ClaudeCallRecord;
        if (r.at >= since) out.push(r);
      } catch {
        // A line cut short: skipped.
      }
    }
  }
  return out;
}

/** How many images a message's content holds (for the log). */
export function countImages(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  return content.filter((b) => (b as { type?: string })?.type === 'image').length;
}
