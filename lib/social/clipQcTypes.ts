import type { ClipPost } from './templateTypes';

/**
 * How fast a stretch of the vendor's clip may play in its shot when the app re-cuts
 * it (the free fix, off in the Standard; the QC agent never cuts): near real time only, never with
 * made-up frames. A 0.4 s stretch slowed into a 1.37 s shot (49ers shot 7,
 * 2026-12-18) and the re-timed Longhorns shots read as a jump or slow motion
 * inside the shot; the user banned those fixes. Outside this, the shot is made again.
 */
export const RECUT_SPEED = { min: 0.9, max: 1.1 } as const;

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
  // Measured (lib/social/clipMeasure.ts): a frame that jumps; the action at other moments than the reference's.
  'frame_jump',
  'timing_mismatch',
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
  frame_jump: 'Picture jumps (a frame cuts to something else)',
  timing_mismatch: 'Action at other moments than the reference',
  other: 'Other',
};

export interface QcIssue {
  kind: QcKind;
  /** severe: the clip is not usable as is; minor: worth a look. Either way nothing is redone until the user says so. */
  severity: 'severe' | 'minor';
  note: string;
  /** Roughly when in the shot, seconds. */
  atS?: number | null;
  /**
   * A motion, timing or camera finding of the picture check that the measured
   * motion contradicts (lib/social/clipMeasure.ts disputeIssues): shown, but
   * not remade by the auto-fix until someone looks (Settings › holdDisputed).
   */
  disputed?: boolean;
}

export interface ClipQc {
  verdict: 'pass' | 'warn' | 'fail';
  issues: QcIssue[];
  /** A rewritten motion prompt when the defect comes from it — applied only when the user chooses to. */
  suggestion?: PromptSuggestion | null;
  checkedAt: string;
  /** The check itself failed (Claude unreachable…): the clip was kept unchecked. */
  error?: string;
  /** The measured motion against the reference (lib/social/clipMeasure.ts ClipMeasure). */
  measure?: ClipMeasureSummary | null;
  /** This check is the auto-fix's second look at the take (Settings › secondLook). */
  secondLook?: SecondLook;
}

/**
 * The auto-fix's second look (lib/queue/autoFix.ts): a take whose only red findings are
 * of kinds the check often gets wrong is checked once more before a paid fix; the second
 * check stands. Kept so the two can be compared later (did the first look cry wolf?).
 */
export interface SecondLook {
  at: string;
  /** The first look's red findings, "kind: note". */
  first: string[];
  /** The second look found something red too. */
  agreed: boolean;
}

/** Finding kinds the check often gets wrong: a take red only for these gets a second look first. */
export const SECOND_LOOK_CLIP_KINDS: readonly string[] = ['camera_mismatch', 'motion_mismatch', 'ending_wrong', 'object_appeared', 'other'];
export const SECOND_LOOK_FRAME_KINDS: readonly string[] = ['framing', 'proportions', 'hands_or_set', 'not_photographic', 'pair_mismatch', 'prompt_mismatch', 'other'];

/** lib/social/clipMeasure.ts ClipMeasure, client-safe. */
export interface ClipMeasureSummary {
  seconds: number;
  person: boolean;
  amount: number | null;
  timingS: number | null;
  tailOurs: number | null;
  tailRef: number | null;
  jumps: { atS: number; ratio: number }[];
  edgesOurs: number | null;
  edgesRef: number | null;
  stillReference: boolean;
  missingIntro: boolean;
  drift: number | null;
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
  // The start and end frames are not one continuous shot (another backdrop, light or size, or
  // the end misses the reference's change): the clip would jump-cut to the end frame.
  'pair_mismatch',
  'other',
] as const;
export type FrameQcKind = (typeof FRAME_QC_KINDS)[number];

export const FRAME_QC_LABEL: Record<FrameQcKind, string> = {
  framing: 'Framing unlike the reference (zoomed in / cropped)',
  proportions: 'Product proportions or drape wrong',
  wrong_side: 'Wrong side of the product',
  design_wrong: 'Design detail wrong (name, number, patch, trim, logo)',
  material_wrong: 'Material, colour or finish wrong (e.g. stitched vs printed)',
  hands_or_set: 'Hands, set or light unlike the reference',
  added_text: 'Added text or logo',
  not_photographic: 'Looks illustrated, not a photo',
  character_wrong: 'Not the same person as the character',
  prompt_mismatch: 'Picture unlike what was asked',
  pair_mismatch: 'Start and end frames do not match (the clip would jump)',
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
  /**
   * Where our start frame shows the product's names, numbers, logos and
   * patches: the clip check crops these at full size from the clip to see
   * lettering change (lib/social/clipQc.ts markSheet).
   */
  marks?: QcMark[];
  checkedAt: string;
  error?: string;
  /** This check is the auto-fix's second look at the frames (Settings › secondLook). */
  secondLook?: SecondLook;
  /** The auto-fix stopped sending the end frame to the video model because it did not match the start: sent again once one does (endFrameAgain). */
  endDropped?: boolean;
}

/** An end frame the clip could land on: nothing severe found on it or on the pair. */
export const endFrameGood = (qc: FrameQc | null | undefined): boolean => Boolean(qc && !qc.error && !qc.issues.some((i) => i.severity === 'severe' && (i.frame === 'end' || i.kind === 'pair_mismatch')));

/**
 * After a new frame check: an end frame that was dropped for not matching goes back to the video model
 * when the new one does match, else the mark is carried on. Left out for good, the book nook's lights only
 * came on in part (2026-12-25). `before`: the shot's check until now.
 */
export function endFrameAgain(before: FrameQc | null | undefined, now: FrameQc | null, endFrameUrl: string | null): { frameQc: FrameQc | null; endFrameToVideo?: true } {
  if (!before?.endDropped || !now) return { frameQc: now };
  return endFrameUrl && endFrameGood(now) ? { frameQc: now, endFrameToVideo: true } : { frameQc: { ...now, endDropped: true } };
}

export interface QcMark {
  /** What it is, in a few words ("back number 34", "chest patch"). */
  label: string;
  box: Box;
}

/** A problem the user saw that a check had passed, kept so every later check of that shot looks for it (lib/social/qcMisses.ts). */
export interface QcMiss {
  segmentId: string;
  /** 1-based shot number. */
  shot: number;
  stage: 'frame' | 'clip';
  note: string;
  at: string;
  /** The area the user boxed on the frame (fractions of its size, top-left origin), when they marked one. */
  region?: { frame: 'start' | 'end'; box: Box } | null;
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

/**
 * The QC rounds over a whole run (lib/queue/qcRounds.ts), after each frame and
 * clip has had its own check:
 *   frames  all start frames side by side: product, outfit, props, person and
 *           light the same from shot to shot
 *   clips   one moment of every clip side by side, in order: continuity
 *           across the cuts, no shot far off the reference
 *   speed   how fast each clip plays against real time (the used stretch of the
 *           vendor's clip squeezed into the shot)
 * `key` is the set of frames/clips the round looked at: a new frame or clip
 * makes the round stale, and it runs again.
 */
export interface QcRoundIssue {
  /** Shot number, 1-based. */
  shot: number;
  severity: 'severe' | 'minor';
  note: string;
}

export interface QcRound {
  key: string;
  verdict: 'pass' | 'warn' | 'fail';
  issues: QcRoundIssue[];
  checkedAt: string;
  error?: string;
}

export interface SpeedRow {
  shot: number;
  /** Played speed: 1 = real time, 2 = twice as fast. */
  speed: number;
  /** Only shots with a person are held to real time; a product shot may be squeezed. */
  person: boolean;
  /** How much our clip moves ÷ how much the same stretch of the reference moves (1 = as much); null = not measured. */
  motion?: number | null;
  /** The reference stretch barely moves: the ratio is not judged. */
  stillReference?: boolean;
  /** Why it is red, in words (speed and/or motion). */
  reason?: string | null;
  verdict: 'pass' | 'fail';
}

export interface AutoFixState {
  /**
   * working: fixes queued or running; done: every frame and clip passed;
   * stopped: a limit was reached; delivered: autopilot exported the video and
   * the export passed its check.
   */
  state: 'working' | 'done' | 'stopped' | 'delivered';
  note: string | null;
  /** Credits the auto-fix has charged on this run. */
  spent: number;
  at: string;
  /**
   * The user pressed Stop auto-fix (lib/queue/autoFix.ts stopAutoFix): nothing more is
   * queued, approved or exported on its own, and the QC agent leaves, until they resume it.
   */
  byUser?: boolean;
}

export interface QcRounds {
  /**
   * An import row's "Auto approve": Approve is pressed for the user as soon as it could be — every
   * frame drawn, nothing being redrawn, the auto-fix / QC agent done — even with a red frame
   * left (lib/queue/autoFix.ts approveWhenAllowed). Frames all green go the autopilot's way.
   */
  autoApprove?: boolean;
  frames?: QcRound | null;
  clips?: QcRound | null;
  speed?: { key: string; verdict: 'pass' | 'fail'; shots: SpeedRow[]; checkedAt: string } | null;
  autoFix?: AutoFixState | null;
  /** Shots (segment ids) the user keeps as they are: the auto-fix never touches them. */
  keep?: string[];
  /** Before the clips: how likely each shot is to come out still, and the motion rewritten for it (lib/social/motionRisk.ts). */
  motionRisk?: MotionRisk | null;
  /** Free fix: the vendor clip (rawVideoUrl) each shot's stretch was searched in, so one clip is searched once (lib/social/autoWindow.ts). */
  windows?: Record<string, { raw: string; picked: string | null; at: string }>;
  /** Shots that ran out of tries and kept their best take (autopilot), with what is still off. */
  bestTakes?: BestTake[];
  /** Autopilot's check of the exported video (lib/social/exportQc.ts). */
  export?: ExportQc | null;
  /** Problems the user reported that the checks had missed; told to every later check of that shot. */
  misses?: QcMiss[];
  /** Part of a QC arena (lib/social/arena.ts): which arm finishes this run, isolated, with its generation limit. */
  arena?: QcArena | null;
  /** Autopilot's QC agent review before export (lib/social/qcReview.ts). */
  agentReview?: AgentReview | null;
  /** Autopilot's QC agent review of the frames, before the clips are made. */
  agentFrameReview?: AgentReview | null;
  /** What this run taught the next one (lib/social/lessons.ts), once it was delivered. */
  lessons?: RunLessons | null;
}

export interface RunLessons {
  at: string;
  /** avoid = what the shot's instructions must state from the start; check = what the app's check missed. */
  shots: { shot: number; kind: 'avoid' | 'check'; stage: 'frame' | 'clip'; note: string }[];
  /** About the image or video model itself, beyond this template (logged to qc-lessons.jsonl). */
  general: string[];
  /** A few lines for the owner. */
  report: string;
  /** The template the shot lessons went into, if any. */
  templateId: string | null;
}

export interface AgentReview {
  state: 'working' | 'done' | 'failed';
  startedAt: string;
  finishedAt?: string | null;
  /** The agent's own words: what it fixed and what is still off. */
  note?: string | null;
  /** Generations it spent, per shot number. */
  gens?: Record<string, number>;
  /** Its verdict per shot (finish): a fault it saw and left is kept_with_fault, never right. */
  shots?: ShotVerdict[] | null;
  /** Ended by the user's Stop auto-fix: resuming starts the review again. */
  byUser?: boolean;
  /** The process running it while working (lib/social/reviewLive.ts): a dead one no longer blocks the run. */
  pid?: number;
  host?: string;
}

/**
 * What a shot must show to pass, written when it is planned (the clone plan or the
 * template adapt) and graded item by item by the frame and clip checks — the "sprint
 * contract" of anthropic.com/engineering/harness-design-long-running-apps.
 *   product  a name, number, logo, patch, colour or part, and which side it is on
 *   talent   the person is our talent (the talent portrait), not the reference's
 *   motion   the moves and their order, the camera, hands
 *   ending   where and how the shot lands
 * Unmet: product and talent are severe (the auto-fix remakes), motion and ending minor.
 */
export const MUST_KINDS = ['product', 'talent', 'motion', 'ending'] as const;
export type MustKind = (typeof MUST_KINDS)[number];
export interface ShotMust {
  kind: MustKind;
  text: string;
}

export interface ShotVerdict {
  shot: number;
  verdict: 'right' | 'kept_with_fault' | 'failed' | 'not_checked';
  /** Every fault still there; '' only when right. */
  faults: string;
  /** What the agent changed in the shot; '' when nothing. */
  changed: string;
}

export interface QcArena {
  /** The base run's id: every run of one test shares it. */
  group: string;
  arm: 'base' | 'app' | 'skill' | 'agent';
  /** Whether the app's auto-fix/autopilot also works on this run (round 1: every arm; round 2: the app arm only). */
  autoFix?: boolean;
  /** Generations (frame redraws + clips) allowed per shot after the shared start. */
  maxGens: number;
  baseRunId?: string;
  startedAt: string;
  /** Set by the arm when it says the video is finished (or gives up), with its own words. */
  finishedAt?: string | null;
  finishNote?: string | null;
}

export interface BestTake {
  shot: number;
  segmentId: string;
  /** Takes compared. */
  of: number;
  /** What is still off in the take kept. */
  note: string;
  at: string;
}

export interface ExportQcIssue {
  /** flash: one stray frame at a cut (lib/social/clipMeasure.ts flashFramesOf). */
  kind: 'length' | 'cut' | 'jump' | 'flash' | 'black' | 'frozen' | 'sound' | 'caption';
  severity: 'severe' | 'minor';
  /** The shot it falls in, 1-based, when it is in one. */
  shot: number | null;
  atS: number | null;
  note: string;
}

export interface ExportQc {
  /** The clips the export was rendered from (qcRounds clipsKey) and its file. */
  key: string;
  exportUrl: string | null;
  /** rendering: the export job is queued or running. */
  state: 'rendering' | 'checked' | 'failed';
  jobId?: string | null;
  verdict?: 'pass' | 'warn' | 'fail';
  issues?: ExportQcIssue[];
  checkedAt?: string;
  error?: string;
}

/**
 * Why a shot may come out still next to the reference, judged from the
 * reference before any clip is paid for:
 *   short     under 2 s — Veo needs ~0.5–1 s to start moving
 *   handheld  the reference's camera sways (a selfie, a phone in hand)
 *   cause     what makes the reference move: the body, the product itself (a
 *             loose dress swinging — a fitted top cannot), the camera, or nothing
 */
export interface ShotMotionRisk {
  shot: number;
  segmentId: string;
  seconds: number;
  /** The reference stretch's frame difference (lib/queue/qcRounds.ts motionOf). */
  referenceMotion: number | null;
  short: boolean;
  handheld: boolean;
  cause: 'body' | 'product' | 'camera' | 'mixed' | 'still';
  level: 'low' | 'medium' | 'high';
  note: string;
  /** The motion text before it was rewritten, to put back. Null when it was not rewritten. */
  originalMotion?: string | null;
  /** The rewritten motion (now the shot's motion), or null. */
  rewrittenMotion?: string | null;
  /** The reference's hand-held camera will be put on this shot's clip (post.handheld). */
  cameraFromReference?: boolean;
}

export interface MotionRisk {
  /** The frames the assessment looked at. */
  key: string;
  shots: ShotMotionRisk[];
  checkedAt: string;
  error?: string;
}

/** One automatic fix, kept on its job (jobs.payload.autoFix). */
export interface AutoFixAttempt {
  /** The kind of fault it fixes: a QC issue kind, 'refused', 'failed', 'speed', 'round'. */
  signal: string;
  /** Which try of this frame/clip this is (1 = the first generation). */
  attempt: number;
  /** What was done differently: 'same', 'suggestion', 'drop_end_frame', 'send_end_frame', 'redraw_frame', 'zoom_out', 'switch_provider'. */
  approach: string;
  /** The fault, in words. */
  reason: string;
  stage: 'frame' | 'clip';
}
