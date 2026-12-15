import { eq } from 'drizzle-orm';
import { db } from '../db';
import { runs } from '../db/schema';
import { notifyEvent } from './index';
import { emitRunEvent } from '../webhooks/events';

/**
 * A video reached a point someone waits for — its frames are ready for
 * review, its clips are made, it was exported, it failed — sent through the
 * notice channels (Telegram / webhook, Settings › Notifications) and as an
 * API webhook event (run.frames_ready / run.clips_ready / run.ready /
 * run.failed, Settings › Webhooks). Runs take 10–30 minutes and stop for
 * approval; without this the work waited unseen.
 * Never throws, never holds the worker up (the webhook is not awaited).
 */
export type RunNotice = 'frames-ready' | 'clips-ready' | 'video-ready' | 'run-failed';

const TEXT: Record<RunNotice, string> = {
  'frames-ready': 'frames are ready for your review',
  'clips-ready': 'clips are made — the editor is open',
  'video-ready': 'exported and ready to download',
  'run-failed': 'stopped with an error',
};

/** The page to open, when the app's address is known (APP_URL); else its path. */
function link(runId: string, kind: RunNotice): string {
  const path = kind === 'video-ready' || kind === 'clips-ready' ? `/editor/${runId}` : `/runs/${runId}`;
  const base = process.env.APP_URL?.replace(/\/$/, '');
  return base ? `${base}${path}` : path;
}

/** `extra.fileUrl`: the export (video-ready), sent as the webhook's links.file. */
export async function notifyRun(
  kind: RunNotice,
  runId: string,
  detail?: string | null,
  extra?: { fileUrl?: string | null; data?: Record<string, unknown> },
): Promise<void> {
  try {
    const [run] = await db.select({ name: runs.name, status: runs.status, brandId: runs.brandId }).from(runs).where(eq(runs.id, runId));
    const name = run?.name ?? 'A video';
    void emitRunEvent(kind, { id: runId, name, status: run?.status ?? 'unknown', brandId: run?.brandId }, detail, extra);
    const text = `“${name}” ${TEXT[kind]}${detail ? `: ${detail.slice(0, 200)}` : '.'} ${link(runId, kind)}`;
    await notifyEvent({ at: Date.now(), account: `run:${runId}`, kind, text });
    // Exported: each of our channels it is tagged to hears it is ready to post there (once per tag).
    if (kind === 'video-ready') await (await import('../channels/notices')).notifyTargetsReady(runId);
  } catch {
    /* a notice must never fail a run */
  }
}
