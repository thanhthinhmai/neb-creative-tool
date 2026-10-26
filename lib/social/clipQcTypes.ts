import type { ClipPost } from './templateTypes';

/** What the automatic clip check can find (lib/social/clipQc.ts). Client-safe: no server imports. */
export const QC_KINDS = [
  'extra_hands',
  'hand_deformed',
  'product_changed',
  'fabric_glitch',
  'object_appeared',
  'added_text',
  'camera_mismatch',
  'ending_wrong',
  'short_clip',
  // Script ads (no reference video): a person's face drifting, the clip not doing what was asked.
  'face_changed',
  'motion_mismatch',
  'other',
] as const;
export type QcKind = (typeof QC_KINDS)[number];

/** In words, for the run page and the editor. */
export const QC_LABEL: Record<QcKind, string> = {
  extra_hands: 'Extra hand or arm',
  hand_deformed: 'Deformed hand',
  product_changed: 'Product changes (lettering, number, patch, colour)',
  fabric_glitch: 'Fabric glitch',
  object_appeared: 'Something appears or vanishes',
  added_text: 'Added text or logo',
  camera_mismatch: 'Camera move unlike the reference',
  ending_wrong: 'Ending unlike the reference',
  short_clip: 'Clip shorter than the shot',
  face_changed: 'Face or person changes',
  motion_mismatch: 'Does not do what was asked',
  other: 'Other',
};

export interface QcIssue {
  kind: QcKind;
  /** severe: the clip is not usable as is; minor: worth a look. Either way nothing is redone until the user says so. */
  severity: 'severe' | 'minor';
  note: string;
  /** Roughly when in the shot, seconds. */
  atS?: number | null;
}

export interface ClipQc {
  verdict: 'pass' | 'warn' | 'fail';
  issues: QcIssue[];
  /** A rewritten motion prompt when the defect comes from it — applied only when the user chooses to. */
  suggestion?: PromptSuggestion | null;
  checkedAt: string;
  /** The check itself failed (Claude unreachable…): the clip was kept unchecked. */
  error?: string;
}

/** What the automatic frame check can find (lib/social/clipQc.ts checkFrames). */
export const FRAME_QC_KINDS = [
  'framing',
  'proportions',
  'wrong_side',
  'design_wrong',
  'material_wrong',
  'hands_or_set',
  'added_text',
  'not_photographic',
  // Script ads: the person is not the character drawn before; the picture is not what the prompt asked.
  'character_wrong',
  'prompt_mismatch',
  'other',
] as const;
export type FrameQcKind = (typeof FRAME_QC_KINDS)[number];

export const FRAME_QC_LABEL: Record<FrameQcKind, string> = {
  framing: 'Framing unlike the reference (zoomed in / cropped)',
  proportions: 'Product proportions or drape wrong',
  wrong_side: 'Wrong side of the product',
  design_wrong: 'Design detail wrong (name, number, patch, trim, logo)',
  material_wrong: 'Lettering made wrong (stitched vs printed)',
  hands_or_set: 'Hands, set or light unlike the reference',
  added_text: 'Added text or logo',
  not_photographic: 'Looks illustrated, not a photo',
  character_wrong: 'Not the same person as the character',
  prompt_mismatch: 'Picture unlike what was asked',
  other: 'Other',
};

export interface FrameQcIssue {
  kind: FrameQcKind;
  severity: 'severe' | 'minor';
  /** Which picture: the start frame or the end frame. */
  frame: 'start' | 'end';
  note: string;
  /** framing only: the product too large (zoom out) or too small (crop in) against the reference. */
  direction?: 'too_close' | 'too_far' | null;
  /** framing only: the product's box in our frame and in the reference, as fractions of the frame (crop in uses them). */
  box?: Box | null;
  referenceBox?: Box | null;
}

export interface FrameQc {
  verdict: 'pass' | 'warn' | 'fail';
  issues: FrameQcIssue[];
  /** What the last fix (Zoom out / Crop in) changed, in words — so a press is never silent. */
  fixNote?: string | null;
  /** Rewritten Picture / Motion when the defect comes from the prompt — applied only when the user chooses to. */
  suggestion?: PromptSuggestion | null;
  checkedAt: string;
  error?: string;
}

/**
 * A prompt rewrite proposed by a check: the whole new text of the shot's
 * Picture and/or Motion field (null = keep that one), and why.
 */
export interface PromptSuggestion {
  picture: string | null;
  /** The new end-frame text, for a shot that lands on a second picture; null = keep it. */
  endPicture?: string | null;
  motion: string | null;
  why: string;
  /** Set once the shot's fields hold the suggested text (the user took it). */
  appliedAt?: string | null;
}

/** A rectangle as fractions of the frame, 0..1. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A shot's frames as they were before a redraw, zoom or crop replaced them. */
export interface FrameVersion {
  frameUrl: string;
  endFrameUrl: string | null;
  frameQc: FrameQc | null;
  /** When it was replaced. */
  at: string;
  /** What replaced it: redraw, zoom out (start/end), crop in, restore. */
  replacedBy: string;
}

/** A clip a shot had before, kept so it can be put back (segments.videoHistory). */
export interface ClipVersion {
  videoUrl: string;
  /** The vendor's clip it was cut from, when kept: an edit can be cut again from it. */
  rawVideoUrl: string | null;
  /** The clip edit it was cut with. */
  post: ClipPost | null;
  qc: ClipQc | null;
  /** The frames it was made from: a clip is restored together with them. */
  frameUrl: string | null;
  endFrameUrl: string | null;
  /** The motion it was made with, so a restore shows what made it. */
  motion: string | null;
  /** When it was replaced. */
  at: string;
  /** What replaced it: regenerate, clip edit, restore. */
  replacedBy: string;
}
