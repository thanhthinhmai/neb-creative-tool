// Core domain vocabulary for the Script -> Ads pipeline.
//
// Mental model (reverse-engineered from the reference product):
//   The voiceover is the A-roll. Every visual is B-roll laid over it.
//   The audio master is the single source of truth for timing — it is
//   generated FIRST, and every segment boundary is derived from its word
//   timestamps. Nothing downstream is allowed to change the timeline.

/** The six stages of a run, in execution order. */
export const RUN_STAGES = [
  'voiceover',
  'planning',
  'images',
  'videos',
  'building_editor',
  'opening_editor',
] as const;
export type RunStage = (typeof RUN_STAGES)[number];

export type StageState = 'waiting' | 'working' | 'ready' | 'failed' | 'skipped';

/** Fan-out stages report submitted/ready counters; the rest are boolean-ish. */
export interface StageProgress {
  state: StageState;
  submitted?: number;
  ready?: number;
  failed?: number;
}

/**
 * full_auto      — run every stage straight through to the editor.
 * review_prompts — stop after IMAGES so a human can check every starter frame
 *                  against its prompt before the videos are made. Frames are
 *                  cheap (one still each); videos are most of the bill. So the
 *                  checkpoint sits exactly where a wrong shot is still cheap to
 *                  fix: edit the prompt, redraw one frame, then approve.
 *                  (The name predates the move; it used to stop after
 *                  planning, where there were no pictures to judge.)
 */
export type RunMode = 'full_auto' | 'review_prompts';

export type RunStatus =
  | 'draft'
  | 'awaiting_confirmation' // estimate shown, waiting for the user to accept the charge
  | 'queued'
  | 'running'
  | 'awaiting_prompt_review' // legacy: review_prompts runs that stopped after planning
  | 'awaiting_frame_review' // review_prompts mode: frames drawn, waiting for approval
  | 'approved' // frame review approved; queued for the worker to make the videos
  | 'approved_plan' // a plan-only review approved; queued to draw frames, then stop again
  | 'ready'
  | 'failed'
  | 'cancelled';

export type SegmentRole = 'hook' | 'body' | 'cta';

/**
 * Which half of the two-axis style system applies to this segment.
 * character — a person on screen doing something
 * explainer — a mechanism/diagram shot (organs, cells, product cutaway)
 */
export type ShotType = 'character' | 'explainer';

export type SegmentState =
  | 'planned'
  | 'queued' // a fix is enqueued but the worker has not claimed it yet
  | 'frame_working'
  | 'frame_ready'
  | 'video_working'
  | 'video_ready'
  | 'needs_review' // generated fine but flagged as low quality — see qualityFlags
  | 'failed';

/**
 * Every clip length any supported vendor offers. The superset, not the menu —
 * which of these are actually usable depends on the configured provider.
 */
export const GEN_LENGTHS = [3, 4, 5, 8] as const;
export type GenLength = (typeof GEN_LENGTHS)[number];

/**
 * Shortest clip the configured video vendor will really produce.
 *
 * Seedance refuses anything under 4s. The adapter used to clamp a 3s request up
 * to 4 — so we generated four seconds, billed three, and lost the difference on
 * every short segment. Setting this to 4 makes the segmenter stop asking for a
 * length the vendor cannot give.
 *
 * NEXT_PUBLIC_ because the editor's "New clip" length buttons read it too, and
 * a client offering 3s while the server refuses it is the same bug in reverse.
 */
export const MIN_GEN_LENGTH = Number(process.env.NEXT_PUBLIC_MIN_GEN_LENGTH ?? 3);

export function usableGenLengths(): GenLength[] {
  const usable = GEN_LENGTHS.filter((l) => l >= MIN_GEN_LENGTH);
  return usable.length ? usable : [GEN_LENGTHS[GEN_LENGTHS.length - 1]];
}

export type AspectRatio = '9:16' | '1:1' | '16:9';

/** A single word with its position in the audio master. */
export interface WordTiming {
  word: string;
  start: number; // seconds
  end: number;
}

export interface Segment {
  id: string; // e.g. "body-7"
  index: number;
  role: SegmentRole;
  shotType: ShotType;

  // Timing — derived from the audio master, never edited by later stages.
  startS: number;
  endS: number;
  text: string; // the voiceover line this segment covers

  // Style resolution
  styleId: string;

  // Identity / continuity
  characterId: string | null; // stable identity across the whole run
  continuityRef: string | null; // segment id whose end frame seeds this frame
  productInShot: boolean;
  productRefId: string | null;

  // Generation
  genLength: GenLength; // what we ask the model for (>= duration, then trimmed)
  framePrompt: string;
  animationPrompt: string;
  needsEndFrame: boolean;

  state: SegmentState;
  frameUrl: string | null;
  endFrameUrl: string | null;
  videoUrl: string | null;
  qualityFlags: string[];
}

/** The duration a segment actually occupies on the timeline. */
export function segmentDuration(s: Pick<Segment, 'startS' | 'endS'>): number {
  return +(s.endS - s.startS).toFixed(3);
}

/** Smallest length the vendor will produce that still covers a duration. */
export function pickGenLength(durationS: number): GenLength {
  const usable = usableGenLengths();
  for (const l of usable) if (durationS <= l) return l;
  return usable[usable.length - 1];
}

/** The four reference categories a brand can upload, max 3 images each. */
export const REFERENCE_KINDS = ['product', 'style', 'character', 'explainer'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const MAX_REFS_PER_KIND = 3;
