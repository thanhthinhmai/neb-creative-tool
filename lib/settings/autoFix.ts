import path from 'node:path';
import { readJson, writeJson } from '../accounts/jsonFile';
import { profileDir } from '../browser/chrome';

/**
 * Settings › QC & auto-fix: whether the worker regenerates a frame or clip
 * the QC marks red, by itself, until it passes (lib/queue/autoFix.ts) — and
 * the limits that keep that loop from spending without end.
 *
 * Off by default: every regeneration costs credits, so the owner turns it on.
 * Read on every call (a small JSON file), so the worker picks a change up
 * without a restart. Kept in the settings backup (lib/accounts/backup.ts).
 */
export interface AutoFixSettings {
  /**
   * Follow the Standard (STANDARD below): the rules of how the QC judges and fixes are the
   * app's, the same in every install. Off = Advanced: the owner sets them. On by default.
   */
  standard: boolean;
  enabled: boolean;
  /** Fix red start/end frames (redraw / zoom out) at the frame review. */
  frames: boolean;
  /** Fix red clips, refused or failed clips, and clips played too fast or too slow. */
  clips: boolean;
  /** Run the whole-run rounds (all frames, all clips, speed) and fix the shots they flag. */
  rounds: boolean;
  /** Tries per frame or clip, the first generation included. */
  maxTries: number;
  /** The same kind of fault this many times: change the approach instead of regenerating the same way. */
  sameFault: number;
  /** Refusals (Flow "prominent people"…) before the approach changes. */
  refusals: number;
  /**
   * The same problem on this many takes of a shot (the first included) stops the shot: it
   * keeps its best take, or waits for a person. 0 = off. The owner's ask (2026-12-18): a
   * Purdy clone's shot 1 garbled the small "2026" on 5 Omni takes in a row (21 minutes).
   */
  repeatStop: number;
  /**
   * Before a paid fix of a finding that is often wrong (set, framing, camera, motion,
   * ending…), the check looks at the same take once more; only a finding the second look
   * also makes is fixed. Product and lettering findings are fixed at once. On by default.
   */
  secondLook: boolean;
  /** Credits the auto-fix may spend on one run; 0 = no limit. */
  budget: number;
  /**
   * Google Flow plan credits the auto-fix and the QC agent may queue for one run
   * (lib/providers/flowCredits.ts sizes each take); 0 = no limit. Flow is priced
   * $0, so `budget` never stops it: at the default limits one 4 s Omni shot could
   * take ~96 credits.
   */
  flowCredits: number;
  /** A person's clip must play between these speeds (1 = real time). */
  speedMin: number;
  speedMax: number;
  /** Speed round: also measure how much each clip moves against the same stretch of the reference. */
  motion: boolean;
  /** Our motion ÷ the reference's below this: the clip is too still (red). */
  motionMin: number;
  /** Above this: it moves too much or too fast (red). */
  motionMax: number;
  /** A reference stretch that barely moves gives a meaningless ratio: skip those shots. */
  skipStillReference: boolean;
  /**
   * Shots that are a still picture in the reference (frozen, or one picture zoomed and
   * panned evenly — lib/social/stillShot.ts) are made from our frame with the same
   * measured move, no video model. Off by default: the user rejected stills in place of
   * shots the reference FILMED (2026-10-10); this only ever takes shots that are stills there.
   */
  stillShots: boolean;
  /** Before the clips: rate each shot's risk of coming out still and rewrite the motion of shots that move by their product (lib/social/motionRisk.ts). Free; on by default. */
  motionPlan: boolean;
  /**
   * Autopilot: carry a run to the finished video with nobody watching —
   * approve the frames once every frame passes, export once every clip
   * passes, check the export, then send the notice. Needs `enabled`.
   */
  autopilot: boolean;
  /** Minor findings about motion, timing, camera, ending, hands or the person count as red too (the user kept catching these). */
  strict: boolean;
  /** Before a paid regeneration, try the stretches of the vendor's clip that follow the reference best (lib/social/autoWindow.ts). Free. */
  freeFixes: boolean;
  /**
   * With the free fix: also try each good stretch re-timed so its moves land where the
   * reference's do (dynamic time warping, lib/social/autoWindow.ts). Free; off by default.
   */
  warp: boolean;
  /**
   * A motion, timing or camera finding of the picture check that the measured motion
   * contradicts (lib/social/clipQc.ts disputeIssues) is marked disputed and not remade by
   * itself: the QC agent or the user looks first. On by default.
   */
  holdDisputed: boolean;
  /**
   * Video model to switch a shot to after its refusals (Flow "prominent people"); empty = never
   * switch; FALLBACK_AUTO = picked from the run's own model (fallbackFor), as the Standard does.
   */
  fallbackVideo: string;
  /** A clip the check finds wrong is remade with `fallbackVideo` from its first retry (not only after refusals). */
  fallbackOnFault: boolean;
  /** A shot out of tries keeps its best take (fewest faults) and the run goes on, instead of stopping for a person. */
  bestTake: boolean;
  /**
   * Autopilot, before delivering: the QC agent (lib/social/qcReview.ts) looks at every clip
   * against the reference once, fixes what a viewer would see (earlier takes first, never a cut),
   * then the app exports. QC arena 2026-11-15: app QC + agent 7.9 vs app QC alone 7.1.
   */
  agentReview: boolean;
  /** Generations the QC agent may spend per shot in that review (0 = earlier takes only). */
  agentGens: number;
  /**
   * Autopilot, before the clips are paid for: the QC agent looks at every frame against
   * the reference and the photos once and redraws what is wrong (a wrong frame makes
   * every clip from it wrong — the arena's sleeveless shot 2). Then the app approves them.
   */
  agentFrameReview: boolean;
  /** Redraws the QC agent may spend per shot in that frame review (0 = earlier versions only). */
  agentFrameGens: number;
}

export const AUTO_FIX_DEFAULTS: AutoFixSettings = {
  standard: true,
  enabled: false,
  frames: true,
  clips: true,
  rounds: true,
  maxTries: 5,
  sameFault: 3,
  refusals: 2,
  repeatStop: 3,
  secondLook: true,
  budget: 30,
  flowCredits: 100,
  speedMin: 0.8,
  speedMax: 1.25,
  motion: true,
  motionMin: 0.6,
  motionMax: 1.6,
  skipStillReference: true,
  motionPlan: true,
  stillShots: false,
  autopilot: false,
  strict: true,
  // Off by default: the user rejected trims they did not ask for ("a failing shot is regenerated, not trimmed").
  freeFixes: false,
  warp: true,
  holdDisputed: true,
  fallbackVideo: 'grok',
  fallbackOnFault: false,
  bestTake: true,
  agentReview: true,
  agentGens: 3,
  agentFrameReview: true,
  agentFrameGens: 2,
};

/**
 * The Standard (the owner's call, 2026-12-18): how the QC judges and fixes, the same in
 * every install, measured on the QC arena and the Purdy / 49ers clones. While `standard`
 * is on these win over what is saved, and saving another value is refused. What costs the
 * owner money or depends on their accounts is left to them: whether auto-fix and the
 * autopilot run at all, the budget, the Flow credits. The fallback model is the Standard's too
 * (the owner's call, 2026-12-21): picked from each run's own model (fallbackFor) — a model
 * chosen by hand went stale twice (a Grok key out of credits, Flow retiring Veo Fast).
 */
export const STANDARD = {
  fallbackVideo: 'auto',
  frames: true,
  clips: true,
  rounds: true,
  maxTries: 4,
  sameFault: 2,
  repeatStop: 3,
  secondLook: true,
  refusals: 2,
  strict: false,
  // Banned by the user: cutting or re-timing a clip on the app's own. A shot 1 cut to seconds
  // 2–4.26 of its vendor clip lost its start and went another way than the reference
  // (run 235085aa, 2026-12-23): a wrong clip is made again.
  freeFixes: false,
  warp: false,
  holdDisputed: true,
  bestTake: true,
  speedMin: 0.95,
  speedMax: 1.25,
  motionPlan: true,
  motion: true,
  skipStillReference: true,
  motionMin: 0.6,
  motionMax: 1.6,
  stillShots: false,
  agentFrameReview: true,
  agentFrameGens: 2,
  agentReview: true,
  agentGens: 2,
  // Only after refusals: the Omni runs' fallback, Veo 3.1 - Lite, makes 8 s clips, squeezed 3–5× into
  // these shots, so what sways a little jerks (Longhorns b7489480, 2026-12-24: shot 4 went from 6× the
  // reference's motion to 9.6× on it).
  fallbackOnFault: false,
} as const satisfies Partial<AutoFixSettings>;

/** fallbackVideo value: the fallback is picked from the run's own model (fallbackFor). */
export const FALLBACK_AUTO = 'auto';

/**
 * The fallback of a run whose video model is `main`, under FALLBACK_AUTO: another family on a
 * model that is offered now (Flow kept only Veo 3.1 - Lite and Omni 1.2 Flash, 2026-12-05).
 * Any Veo (Flow, Gemini API…) → Omni 1.2 Flash; Omni or any other model → Veo 3.1 - Lite.
 */
export function autoFallback(main: string | null | undefined): string {
  const m = (main ?? '').toLowerCase();
  if (/veo/.test(m)) return 'flow:Omni 1.2 Flash';
  return 'flow:Veo 3.1 - Lite';
}

/** The fallback video model for a run whose own model is `main`: the saved one, or picked from `main`. */
export function fallbackFor(s: Pick<AutoFixSettings, 'fallbackVideo'>, main: string | null | undefined): string {
  const v = s.fallbackVideo.trim();
  return v === FALLBACK_AUTO ? autoFallback(main) : v;
}

export type StandardKey = keyof typeof STANDARD;
export const STANDARD_KEYS = Object.keys(STANDARD) as StandardKey[];

const file = () => path.join(path.dirname(profileDir('flow')), 'auto-fix-settings.json');

/** What is saved, the Standard not applied. */
function readSaved(): AutoFixSettings {
  return { ...AUTO_FIX_DEFAULTS, ...readJson<Partial<AutoFixSettings>>(file(), () => ({})) };
}

export function readAutoFixSettings(): AutoFixSettings {
  const saved = readSaved();
  return saved.standard ? { ...saved, ...STANDARD } : saved;
}

function int(v: unknown, label: string, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label}: a whole number from ${min} to ${max}.`);
  return n;
}

function num(v: unknown, label: string, min: number, max: number): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label}: a number from ${min} to ${max}.`);
  return Math.round(n * 100) / 100;
}

export function saveAutoFixSettings(input: Partial<AutoFixSettings>): AutoFixSettings {
  const saved = readSaved();
  const standard = input.standard === undefined ? saved.standard : Boolean(input.standard);
  if (standard) {
    // A Standard value sent back unchanged (a form saving every field) is fine; another one is not.
    const changed = STANDARD_KEYS.filter((k) => input[k] !== undefined && String(input[k]) !== String(STANDARD[k]));
    if (changed.length) throw new Error(`${changed.join(', ')} follow${changed.length === 1 ? 's' : ''} the Standard. Turn the Standard off (Advanced) to change ${changed.length === 1 ? 'it' : 'them'}.`);
  }
  // Leaving the Standard starts Advanced from the Standard's values, not from older saved ones.
  const next: AutoFixSettings = saved.standard && !standard ? { ...saved, ...STANDARD } : { ...saved };
  next.standard = standard;
  for (const k of ['enabled', 'frames', 'clips', 'rounds', 'motion', 'skipStillReference', 'motionPlan', 'stillShots', 'autopilot', 'strict', 'freeFixes', 'warp', 'holdDisputed', 'fallbackOnFault', 'bestTake', 'agentReview', 'agentFrameReview', 'secondLook'] as const) if (input[k] !== undefined) next[k] = Boolean(input[k]);
  if (input.fallbackVideo !== undefined) {
    const v = String(input.fallbackVideo ?? '').trim();
    if (v.length > 80) throw new Error('Fallback video model: at most 80 characters.');
    next.fallbackVideo = v;
  }
  if (input.maxTries !== undefined) next.maxTries = int(input.maxTries, 'Tries per frame or clip', 1, 20);
  if (input.sameFault !== undefined) next.sameFault = int(input.sameFault, 'Same fault before changing approach', 1, 20);
  if (input.agentFrameGens !== undefined) next.agentFrameGens = int(input.agentFrameGens, 'QC agent redraws per frame', 0, 10);
  if (input.agentGens !== undefined) next.agentGens = int(input.agentGens, 'QC agent generations per shot', 0, 10);
  if (input.repeatStop !== undefined) next.repeatStop = int(input.repeatStop, 'Stop when the same problem shows', 0, 20);
  if (input.refusals !== undefined) next.refusals = int(input.refusals, 'Refusals before changing approach', 1, 20);
  if (input.budget !== undefined) next.budget = num(input.budget, 'Budget per run', 0, 100000);
  if (input.flowCredits !== undefined) next.flowCredits = int(input.flowCredits, 'Flow credits per run', 0, 100000);
  if (input.speedMin !== undefined) next.speedMin = num(input.speedMin, 'Slowest speed', 0.1, 1);
  if (input.speedMax !== undefined) next.speedMax = num(input.speedMax, 'Fastest speed', 1, 10);
  if (input.motionMin !== undefined) next.motionMin = num(input.motionMin, 'Least motion', 0, 1);
  if (input.motionMax !== undefined) next.motionMax = num(input.motionMax, 'Most motion', 1, 20);
  writeJson(file(), next);
  return next.standard ? { ...next, ...STANDARD } : next;
}
