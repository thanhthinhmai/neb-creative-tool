/**
 * Speed of the whole finished ad, chosen in the editor.
 *
 * Applied as the LAST step of the render — picture, voiceover and captions are
 * assembled at 1x exactly as before, then the whole thing is played faster
 * together (video timestamps divided, audio time-stretched with its pitch
 * kept). Nothing upstream is re-timed, so clip boundaries and captions cannot
 * drift apart, and changing the speed never means regenerating a clip.
 *
 * Faster only, by design: slowing a finished ad down would stretch every AI
 * clip, and they carry well under a second of spare footage.
 */
export const PLAYBACK_SPEEDS = [1, 1.1, 1.15, 1.2, 1.25, 1.3, 1.5] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export function isPlaybackSpeed(v: unknown): v is PlaybackSpeed {
  return typeof v === 'number' && (PLAYBACK_SPEEDS as readonly number[]).includes(v);
}

/** Seconds of finished video for a 1x duration at this speed. */
export function atSpeed(seconds: number, speed: number): number {
  return seconds / (speed > 0 ? speed : 1);
}
