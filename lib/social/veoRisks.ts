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
  id: 'hanging_turn' | 'heavy_squeeze' | 'hand_held';
  title: string;
  problem: string;
  recipe: string;
}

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
