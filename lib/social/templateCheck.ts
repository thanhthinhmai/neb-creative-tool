import { inArray } from 'drizzle-orm';
import { db } from '../db';
import { runs, segments, socialProjects } from '../db/schema';

/**
 * Why a video cannot be saved as a template, before any model call; null when
 * it can. One rule for the save (POST /api/templates/save refuses with the
 * reason) and for the pages that offer "Save as template" (they show the
 * reason on a disabled button instead of a form the server would refuse).
 * Answers for many videos at once (the Videos list): three queries in all.
 */
export async function templateBlockers(projectIds: string[], brandId: string): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const ids = [...new Set(projectIds)];
  if (!ids.length) return out;
  const projects = await db
    .select({ id: socialProjects.id, brandId: socialProjects.brandId, runId: socialProjects.runId, durationS: socialProjects.durationS })
    .from(socialProjects)
    .where(inArray(socialProjects.id, ids));
  const runIds = projects.map((p) => p.runId).filter((r): r is string => Boolean(r));
  const runRows = runIds.length ? await db.select({ id: runs.id, audioSeconds: runs.audioSeconds }).from(runs).where(inArray(runs.id, runIds)) : [];
  const segRows = runIds.length ? await db.select({ runId: segments.runId, videoUrl: segments.videoUrl }).from(segments).where(inArray(segments.runId, runIds)) : [];
  for (const id of ids) {
    const p = projects.find((x) => x.id === id);
    if (!p || p.brandId !== brandId) {
      out.set(id, 'Video not found.');
      continue;
    }
    if (!p.runId) {
      out.set(id, 'Create the video first: a template is saved from a finished video.');
      continue;
    }
    const run = runRows.find((r) => r.id === p.runId);
    const segs = segRows.filter((s) => s.runId === p.runId);
    if (!run) out.set(id, 'Video not found.');
    else if (!segs.length) out.set(id, 'The video has no shots.');
    else if (segs.some((s) => !s.videoUrl)) out.set(id, 'Every shot needs its clip before the video can be a template.');
    // Same rule as saveTemplateFromProject (lib/social/template.ts): the run's timeline is the reference's.
    else if (Math.abs((run.audioSeconds ?? 0) - p.durationS) >= 0.1)
      out.set(id, 'This video does not follow its reference shot for shot (shots added or removed), so it cannot be a template.');
    else out.set(id, null);
  }
  return out;
}

export async function templateBlocker(projectId: string, brandId: string): Promise<string | null> {
  const why = (await templateBlockers([projectId], brandId)).get(projectId);
  return why === undefined ? 'Video not found.' : why;
}
