/**
 * The part of the frame the platform's own UI does not cover, as fractions of
 * the frame inset from each edge. Preset captions, the headline and coarse
 * on-screen text are placed inside it, by the export (lib/render/captions.ts)
 * and the editor canvas alike; text placed where a reference video had it
 * keeps the reference's position.
 *
 * Full-screen vertical video (TikTok, Reels, Shorts) loses its top to the tab
 * bar and its bottom fifth to the description and the music line, and the
 * right edge to the like/comment/share column: content stays inside x 8–92%,
 * y 12–78% (the fframes video guide's portrait rule; Remotion's layout guide
 * asks for at least 80 px of a 1080 px width on the sides). Other formats keep
 * 8% on each side and the classic 8% / 16% top and bottom.
 */
export interface SafeZone {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Tall enough to be shown full screen with platform UI over it (9:16 is 1.78; 4:5 is 1.25). */
const FULL_SCREEN_RATIO = 1.6;

export function safeZone(width: number, height: number): SafeZone {
  const tall = width > 0 && height / width >= FULL_SCREEN_RATIO;
  return tall ? { left: 0.08, right: 0.08, top: 0.12, bottom: 0.22 } : { left: 0.08, right: 0.08, top: 0.08, bottom: 0.16 };
}

/** The same zone for an aspect ratio name such as '9:16'. */
export function safeZoneForAspect(aspect: string): SafeZone {
  const [w, h] = aspect.split(':').map(Number);
  return w > 0 && h > 0 ? safeZone(w, h) : safeZone(9, 16);
}
