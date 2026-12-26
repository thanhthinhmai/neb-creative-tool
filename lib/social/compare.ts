import { eq } from 'drizzle-orm';
import { db } from '../db';
import { projects } from '../db/schema';
import { runReference, shotWindow, type ShotPlace } from './clipQc';
import type { CompareShot } from './compareSync';

export interface CompareData {
  referenceUrl: string;
  /** The current export; null until the video is exported. */
  videoUrl: string | null;
  /** How much faster than the timeline it was exported. */
  speed: number;
  shots: CompareShot[];
}

/** A finished video and the reference it copies, for playing them side by side; null when it has no reference. */
export async function compareFor(runId: string, segs: ShotPlace[]): Promise<CompareData | null> {
  const ref = await runReference(runId);
  if (!ref) return null;
  const [p] = await db.select({ url: projects.exportUrl, speed: projects.exportSpeed }).from(projects).where(eq(projects.runId, runId));
  return {
    referenceUrl: ref.url,
    videoUrl: p?.url ?? null,
    speed: p?.speed || 1,
    shots: segs.map((s) => {
      const w = shotWindow(s, ref.sameTimeline);
      return { startS: s.startS, endS: s.endS, refStartS: w?.startS ?? null, refEndS: w?.endS ?? null };
    }),
  };
}
