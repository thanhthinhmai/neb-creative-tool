/**
 * Playing a finished video next to its reference (components/social/CompareVideo.tsx):
 * which moment of the reference belongs to a moment of ours. A clone can skip shots or
 * add its own, so the two timelines are matched shot by shot. Client-safe.
 */
export interface CompareShot {
  startS: number;
  endS: number;
  /** Its stretch of the reference; null for a scene the reference does not have. */
  refStartS: number | null;
  refEndS: number | null;
}

/** Which shot is on screen at `t`; -1 when there are none. */
export function shotAt(shots: CompareShot[], t: number): number {
  let at = -1;
  for (const [i, s] of shots.entries()) if (i === 0 || t >= s.startS - 0.001) at = i;
  return at;
}

/** The reference's moment for `t` of ours; null while a scene of ours has no counterpart. */
export function referenceTime(shots: CompareShot[], t: number): number | null {
  const s = shots[shotAt(shots, t)];
  if (!s) return Math.max(0, t);
  if (s.refStartS == null || s.refEndS == null) return null;
  const ours = s.endS - s.startS;
  const k = ours > 0 ? Math.min(1, Math.max(0, (t - s.startS) / ours)) : 0;
  // Just short of the cut: the last frame of the shot, not the first of the next.
  return Math.min(s.refStartS + k * (s.refEndS - s.refStartS), Math.max(s.refStartS, s.refEndS - 0.02));
}

/** The shots describe this file: a timeline changed in the editor has another length, and they no longer fit it. */
export function shotsFit(shots: CompareShot[], fileSeconds: number, speed: number): boolean {
  return shots.length > 0 && Math.abs(fileSeconds * speed - shots[shots.length - 1].endS) <= 0.3;
}
