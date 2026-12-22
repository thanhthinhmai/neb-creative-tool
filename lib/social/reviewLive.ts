import { hostname } from 'node:os';
import type { AgentReview } from './clipQcTypes';

/** A review left "working" this long no longer blocks the run, whatever its process. */
export const REVIEW_STALE_MS = 3 * 3_600_000;

/** Who runs a review: written when it starts (lib/social/qcReview.ts startAgentReview). */
export function reviewOwner(): { pid: number; host: string } {
  return { pid: process.pid, host: hostname() };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process is there, only not ours to signal.
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

/**
 * A QC agent review still running, so the auto-fix waits for it. It runs inside the process
 * that started it (the worker, the app or a script): when that process died — a restart of
 * the worker mid-review, test 7 on 2026-12-19 — the review is gone and the run must not wait
 * the three hours of REVIEW_STALE_MS for it. Another machine's process cannot be looked at:
 * there only the age counts.
 */
export function reviewBlocks(r: AgentReview | null | undefined): boolean {
  if (r?.state !== 'working') return false;
  if (Date.now() - new Date(r.startedAt).getTime() >= REVIEW_STALE_MS) return false;
  if (r.pid && r.host === hostname() && !alive(r.pid)) return false;
  return true;
}
