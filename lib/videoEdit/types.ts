/**
 * An uploaded video being edited by chat (Edit video page, lib/videoEdit).
 *
 * The source file is never changed. The edit is a list of shots, each a
 * stretch of the source (from–to, in source seconds) with what was done to it;
 * lib/videoEdit/build.ts turns that list into the run's segments and audio so
 * the editor and renderRun can show and export it.
 */

export type ShotZoom = {
  /** Where burned-in text sits: the picture is zoomed so that band leaves the frame. */
  band: 'top' | 'bottom' | 'both';
  /** How much of the frame height the band takes (0.05–0.35). */
  amount: number;
};

export type ShotText = {
  text: string;
  position: 'top' | 'middle' | 'bottom';
  size: 'small' | 'medium' | 'large';
};

export type ShotAiClip = {
  /** The vendor's edit of the source stretch aiFrom–aiTo (played at 1×). */
  url: string;
  prompt: string;
  aiFrom: number;
  aiTo: number;
  at: string;
};

export interface EditShot {
  /** Stable id (never shown): positions change as shots move. */
  id: string;
  from: number;
  to: number;
  /** Playback speed, 0.25–4. */
  speed: number;
  zoom?: ShotZoom | null;
  text?: ShotText | null;
  ai?: ShotAiClip | null;
}

export interface EditState {
  version: 1;
  sourceUrl: string;
  width: number;
  height: number;
  durationS: number;
  hasAudio: boolean;
  aspectRatio: '9:16' | '1:1' | '16:9';
  /** What the source says, in source seconds (ElevenLabs); empty when silent or not transcribed. */
  words: { word: string; start: number; end: number }[];
  shots: EditShot[];
  /** Captions from the spoken words, burned in at render. */
  captions: { on: boolean; preset: string | null };
  /** The source's own sound, 0 = muted. */
  audio: { volume: number };
  /**
   * Areas erased from every shot (LaMa, lib/render/inpaint.ts): fractions
   * (0–1) of the source frame, x/y = top-left. Logos, timestamps, stray
   * objects in the user's own footage. Older edits have none.
   */
  erase?: EraseArea[];
}

export interface EraseArea {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One step of the undo history: the state before an edit, and what the edit was. */
export interface EditHistoryEntry {
  at: string;
  what: string;
  state: EditState;
}
