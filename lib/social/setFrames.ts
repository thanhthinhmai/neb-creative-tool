import { asc, eq } from 'drizzle-orm';
import { db } from '../db';
import { segments } from '../db/schema';

/**
 * The frame a copied shot's backdrop must match when it is drawn
 * (lib/social/replica.ts ReplicaShot.setUrls): the shot it names as filmed in the
 * same place (segments.setRef — the plan's sameSetAs, or the user's pick on the
 * run page), else the first shot that names it, else another shot that names the
 * same one. Empty when the shot shares its place with nobody, or none of those
 * has a frame yet.
 *
 * Why: every copied frame was drawn on its own from its reference frame, so when
 * shot 1 of three on grey fur was redrawn it came back on a grey fur of another
 * tone and pile than shots 2 and 3 (customer feedback 2026-12-01).
 */
export async function setFramesFor(seg: { id: string; runId: string; key: string; setRef: string | null }): Promise<string[]> {
  const rows = await db
    .select({ id: segments.id, key: segments.key, setRef: segments.setRef, frameUrl: segments.frameUrl })
    .from(segments)
    .where(eq(segments.runId, seg.runId))
    .orderBy(asc(segments.index));
  const usable = (u: string | null | undefined): u is string => Boolean(u && !u.startsWith('mock://'));
  const others = rows.filter((r) => r.id !== seg.id && usable(r.frameUrl));
  const pick =
    (seg.setRef ? others.find((r) => r.key === seg.setRef) : undefined) ??
    others.find((r) => r.setRef === seg.key) ??
    (seg.setRef ? others.find((r) => r.setRef === seg.setRef) : undefined);
  return pick?.frameUrl ? [pick.frameUrl] : [];
}
