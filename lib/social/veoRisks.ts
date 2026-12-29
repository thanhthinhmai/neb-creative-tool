/**
 * Shots the video model is known to get wrong, recognised from the words and
 * timing before anything is paid for, each with the recipe that worked. A
 * hanging jersey asked to turn a little cost seven clips (Fast and Quality)
 * before the hand-turn recipe; the frame review should have said so first.
 *
 * Client-safe: plain functions over a shot's fields, shown at the frame review,
 * on the run page and in the editor. Add a risk here when a clone finds a new
 * one, with the take count that proved it.
 */

export interface VeoRisk {
  id: 'hanging_turn' | 'cloth_fold' | 'heavy_squeeze' | 'hand_held';
  title: string;
  problem: string;
  recipe: string;
}

/**
 * The same failures, told to Claude while it plans (lib/social/analyze.ts PLAN_SYSTEM), whatever
 * video model is picked later. Only what paid clips proved: a rule from a vendor's guide ("one
 * continuous shot, no cuts") made a good shot worse when tried (NO_CUT_GUARD, 2026-12-07).
 */
export const PLAN_PITFALLS = `KNOWN FAILURES of the video models. Each one was paid for; plan around them:
- A garment or other product hanging free that is asked to turn, swing or
  settle spins edge-on, once or twice round, and its lettering garbles: 6 of 6
  clips, whatever the words. A small sway or turn in the reference is left out:
  framePrompt shows the product already in place, motionPrompt says it hangs
  still, must agrees. When a full turn to the other side IS the shot's point,
  keep it, set useEndFrame, and say in advice that the model often fails this
  turn and that a hand turning the hanger half a turn is what has worked.
- Cloth that is folded, rolled or turned over during the shot (a collar, a hem, a
  cuff): the cloth melts from one shape into the other, or a part vanishes. One
  collar roll was made whole, in two pieces and in three, with an end frame each
  time, and refused every time. Keep the reference's framing and timing but not the
  fold: the hand holds the edge still, points at the detail or slides along it, and
  the camera move carries the shot. When the folded state is the point, framePrompt
  shows it already folded. must agrees, and advice says what was changed and why.
  Lifting, holding up or unfolding a whole garment is not this: it works.
- "Hand-held" is read as hands, and they are drawn in. Write "a slight, slow
  drift" instead.
- A camera that pulls out onto parts of the product the first frame does not
  show: the model makes them up, 5 of 5 clips, every part named in the words or
  not. Set useEndFrame, and let stateEnd name the whole product as the photos show it.
- In a shot under about 1.2 seconds only ONE movement survives. Name the main
  one and leave the rest out.`;

interface ShotLike {
  frameSubject?: string | null;
  framePrompt?: string | null;
  animationSubject?: string | null;
  startS: number;
  endS: number;
  genLength: number;
  post?: { fromS?: number; toS?: number; actionInWindow?: boolean } | null;
}

const HANGING = /\b(hang(s|ing)?|hanger|hook|clothes rail|on a rail)\b/i;
const TURNS = /\b(turn(s|ing)?|rotat\w*|swing(s|ing)?|swivel\w*|twist\w*|pivot\w*|spin(s|ning)?|sway(s|ing)? (around|round))\b/i;
/** The recipe that worked: a hand turns the hanger half a turn, front to back. */
const HAND_TURN = /\bhand\b[^.]*\b(turns?|rotates?)\b[^.]*\bhanger\b|half a turn|180/i;

const CLOTH = '(?:collars?|hems?|cuffs?|sleeves?|neckbands?|waistbands?|plackets?|lapels?|hoods?|fabric|cloth|jersey|shirt|garment|sweater|hoodie|jacket|scarf|blanket|towel)';
/** Cloth being folded in the shot. Not cloth that is folded already ("a folded jersey"), a turn of the whole garment, or a camera roll. */
const CLOTH_FOLD = [
  // the hand rolls up the left sleeve · folding the collar down
  new RegExp(`\\b(?:fold|folds|folding|roll|rolls|rolling|curls?|curling|flips?|flipping)(?! of\\b)(?: \\w+){0,4}? ${CLOTH}\\b`, 'i'),
  // turns the collar down · turn the jersey inside out
  new RegExp(`\\b(?:turn|turns|turning)(?: \\w+){1,4}? ${CLOTH} (?:over|down|inside out)\\b`, 'i'),
  // the back of the collar slowly curls over · the fabric folds and …
  new RegExp(`\\b${CLOTH}(?: \\w+){0,3}? (?:(?:folds|rolls|curls|flips|turns|is folded|is rolled|is flipped|is turned) (?:over|down|inside out|in on itself)|folds (?:and|as|while|toward))\\b`, 'i'),
];
/** "does not fold the collar", "without rolling the sleeve", "never folds". */
const DENIED = /\b(?:not|never|no|without|nothing|nobody|don't|doesn't)\b[^.;]*$/i;

/** The words that ask for cloth to be folded, rolled or turned over, or null. */
export function clothFold(motion: string): string | null {
  for (const sentence of motion.split(/(?<=[.;!?])\s+/)) {
    for (const re of CLOTH_FOLD) {
      const m = re.exec(sentence);
      if (m && !DENIED.test(sentence.slice(0, m.index))) return m[0];
    }
  }
  return null;
}

export function veoRisks(s: ShotLike): VeoRisk[] {
  const motion = s.animationSubject ?? '';
  const picture = `${s.frameSubject ?? ''} ${s.framePrompt ?? ''}`;
  const out: VeoRisk[] = [];

  if (HANGING.test(`${picture} ${motion}`) && TURNS.test(motion) && !HAND_TURN.test(motion)) {
    out.push({
      id: 'hanging_turn',
      title: 'Hanging garment asked to turn',
      problem:
        'Veo spins a garment on a hanger through one or two full turns, edge-on, when asked for a small turn or swing — 6 of 6 takes on one jersey, Fast and Quality, whatever the wording, with or without an end frame. Lettering smears and it may invent a front.',
      recipe:
        'Restage it before paying for the clip: a bare forearm holds the hanger hook and turns it half a turn, front to back — start frame the FRONT, end frame the BACK — then holds (worked first take). Or let it hang still and add the movement with Clip edit → Push in.',
    });
  }

  const fold = clothFold(motion);
  if (fold) {
    out.push({
      id: 'cloth_fold',
      title: 'Cloth folded or turned over by hand',
      problem: `The motion asks for "${fold}". The model melts cloth from one shape into the other instead of folding it, or loses a part of it: one collar roll was made whole, in two pieces and in three, with an end frame each time, and refused every time.`,
      recipe:
        'Not a fold: the hand holds the edge still, points at the detail or slides along it, while the camera slowly moves closer. If the folded look is the point, draw the start frame already folded and let the clip only hold it.',
    });
  }

  const shot = s.endS - s.startS;
  const used = (s.post?.toS ?? s.genLength) - (s.post?.fromS ?? 0);
  if (shot > 0 && used / shot > 6 && !s.post?.actionInWindow) {
    out.push({
      id: 'heavy_squeeze',
      title: `Clip squeezed ${(used / shot).toFixed(0)}×`,
      problem: `The model's ${used.toFixed(1)}s are played in ${shot.toFixed(2)}s: any action spread over the clip becomes a jump, and a slow one is lost.`,
      recipe:
        'Ask for the whole action in the first seconds (post.actionInWindow with Use to ≈ 1.5–2s), or after the clip is made keep only the stretch with the action (Clip edit → Use from / Use to).',
    });
  }

  if (/\bhand-?held\b/i.test(motion)) {
    out.push({
      id: 'hand_held',
      title: '"Hand-held" in the motion',
      problem: 'Veo reads "hand-held" as hands and adds them to the shot.',
      recipe: 'Write the camera move itself ("a slight, slow drift") instead of "hand-held".',
    });
  }
  return out;
}
