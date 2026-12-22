import { getStyle } from './styles';
import { EMPTY_SCENE_GUARD, MOTION_GUARD, MOUTH_GUARD } from './motion';

/**
 * The one place a vendor-ready prompt is assembled.
 *
 * Composition order matters and is deliberate:
 *   subject → character description → style fragment
 *
 * The subject is what a human or the planner wrote. The character description
 * is restated verbatim on every shot featuring that character — repetition is
 * the whole consistency mechanism. The style fragment is appended LAST and is
 * never authored by the model, which is what stops the look drifting between
 * shots and stops style words being applied twice.
 *
 * Keeping this in one function means a style change, a prompt edit, and an AI
 * fix all rebuild the prompt the same way.
 */
export function composeFramePrompt(args: {
  subject: string;
  characterDescription?: string | null;
  styleId?: string | null;
}): string {
  const style = args.styleId ? getStyle(args.styleId) : undefined;
  return [args.subject, args.characterDescription, style?.framePrompt]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join('. ');
}

export function composeAnimationPrompt(args: {
  subject: string;
  styleId?: string | null;
  /**
   * true   a person is in the shot: the mouth guard goes in.
   * false  nobody is: the empty-scene guard goes in, so no one is invented.
   * unset  unknown (a free-form new clip): neither.
   */
  hasPerson?: boolean;
  /**
   * The shot's length. A script ad keeps only the first seconds of the clip
   * (Veo makes 8s; a 4.7s shot keeps 0–4.7s), and Veo eases in: the action
   * written for the shot often began after the cut, and every shot of a
   * Grüns test looked still. Said so the action starts at once.
   */
  shotSeconds?: number;
}): string {
  const style = args.styleId ? getStyle(args.styleId) : undefined;
  const timing =
    args.shotSeconds && args.shotSeconds > 0
      ? `The action begins in the very first moment of the clip and is clearly visible within the first ${Math.max(1, Math.min(args.shotSeconds, 8)).toFixed(1)} seconds.`
      : null;
  // Action, then the mouth (weighted early), then the style's motion, then what
  // must not change. See lib/domain/motion.ts.
  const who =
    args.hasPerson === true ? MOUTH_GUARD : args.hasPerson === false ? EMPTY_SCENE_GUARD : null;
  return [args.subject, timing, who, style?.animationPrompt, MOTION_GUARD]
    .map((s) => s?.trim())
    .filter(Boolean)
    .join('. ');
}

export type ReferenceRole = 'product' | 'character' | 'continuity' | 'set';

/**
 * Tells the image model what each attached reference is FOR.
 *
 * Handed three images with no explanation, the model treats them all as
 * "make it look like this". The continuity frame — the previous shot of the
 * same person, attached to keep her face — was copied whole: a shot written as
 * a close-up of a palm on a desk came back in the car from the shot before.
 * Products must be reproduced; people must only be recognised.
 */
export function referenceGuide(roles: ReferenceRole[]): string | null {
  if (roles.length === 0) return null;
  const n = (i: number) => `image ${i + 1}`;
  const products = roles.flatMap((r, i) => (r === 'product' ? [n(i)] : []));
  const people = roles.flatMap((r, i) => (r === 'character' || r === 'continuity' ? [n(i)] : []));
  const sets = roles.flatMap((r, i) => (r === 'set' ? [n(i)] : []));
  const parts: string[] = [];
  if (products.length) {
    parts.push(
      // Only the product: a product photo's own white background or studio
      // light must not replace the scene the prompt describes.
      `Reference ${products.join(' and ')}: the real product (its packaging, or the item itself) — reproduce its ` +
        `shape, colours, logos, lettering, labels and details exactly as shown. Take only the product from ` +
        `these photos; the setting, framing and light come from the description below.`,
    );
  }
  if (people.length) {
    parts.push(
      `Reference ${people.join(' and ')}: the person in this ad — keep ONLY their ` +
        `face, hair and clothing. Take the location, background, framing, pose and composition ` +
        `from this description, never from that image.`,
    );
  }
  if (sets.length) {
    // Same place, another shot: the set carries over, the framing does not —
    // or the shot comes back as a copy of the earlier one.
    parts.push(
      `Reference ${sets.join(' and ')}: an earlier shot of this ad in the same place — keep its set exactly: the ` +
        `background, surface, props, light and colour. Take the framing, camera distance and angle, and what happens, ` +
        `from the description below, not from that image.`,
    );
  }
  return parts.join(' ');
}

/**
 * Said of every frame drawn, whatever the ad (the user's rule, 2026-12-19, after a 49ers clone):
 *   people   an ordinary member of the public, never anyone famous — a man in the player's jersey
 *            came out looking like a star, and Flow refused every clip of him as a "prominent
 *            person" (PROMINENT_PEOPLE_FILTER_FAILED), on the run's model and the fallback alike;
 *   brands   other brands' logos and badges are left off — a drawn Porsche crest came out crooked
 *            on the hood, a fault the viewer sees at once and no take fixed. Our product keeps its own.
 */
export const FRAME_RULES =
  'Any person shown is an ordinary, non-famous member of the public with an everyday look of their own — not ' +
  'resembling any athlete, celebrity or public figure, including the player whose name or number is on the product. ' +
  "Other brands' logos, badges and emblems (on cars, signs, props and other people's clothes) are left off: those " +
  'surfaces are plain. Our product keeps every mark of its own.';

/** A frame prompt with its reference guide in front, when there are references, and FRAME_RULES after. */
export function withReferenceGuide(prompt: string, roles: ReferenceRole[]): string {
  const guide = referenceGuide(roles);
  return `${guide ? `${guide}\n\n` : ''}${prompt}\n\n${FRAME_RULES}`;
}
