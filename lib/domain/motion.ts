/**
 * What an image-to-video model can and cannot be asked to do.
 *
 * Every rule here is a failure seen in a real run, not a style preference:
 *
 *   camera       "the camera tilts down into the drawer" — the model had to
 *                invent everything below the frame, and invented a second
 *                drawer sliding open. Some styles also forbid camera movement
 *                outright, so a planner-written camera move contradicted the
 *                style fragment appended after it. Camera behaviour now comes
 *                from the style alone.
 *   liquids      "tilts the shaker so the sludge slides" — she poured the
 *                drink onto the floor. Fluids are the physics these models get
 *                most wrong, and they always overdo them.
 *   small items  "the gummies tumble into her palm" — every frame redrew the
 *                gummies, and the bear shapes came out as round blobs. The
 *                video model never sees the product photo, only the first
 *                frame, so anything small that moves loses its shape.
 *   talking      a silent clip of someone talking under a voiceover is a lip
 *                sync error in every frame.
 *
 * Shared by the planner (which writes the first prompts) and the rewriter
 * (Fix with AI), so a fix can never reintroduce what the plan avoided.
 */
export const MOTION_RULES = `
- Describe ONE small, physically simple subject action. 3-8 second clips from a
  still: less motion always looks better than more.
- NEVER describe camera movement (tilt, pan, push, pull, follow, reveal, zoom).
  Camera behaviour is set by the art style and appended automatically; a camera
  move here contradicts it, and any move that reveals what is outside the frame
  makes the model invent it.
- No liquids being poured, tipped, spilled or splashed. A drink is held, raised
  or looked at; it stays inside its container.
- Small products (gummies, capsules, pills, sachet contents) never fall, tumble,
  pour, roll or shift. They rest still in a palm or on a surface; the person
  may raise or lower the hand holding them. If their shape matters, the frame
  must show them large and close.
- Nothing opens, closes, appears or disappears on its own: doors, drawers,
  lids and packaging stay as they are unless the one action is a hand doing it.
- People do not talk, mouth words or lip-sync — the clip is silent under a
  voiceover. Use a reaction instead: a look, a smile, a grimace, a nod. No
  sighs, exhales, yawns or laughs either: each one opens the mouth.
- A product with a printed label (pouch, sachet, box, bottle) is never turned,
  rotated, tilted, flipped or squeezed. It is held still with the label facing
  the lens. The video model has never seen the real label and redraws it the
  moment the product moves — the text comes out garbled.
- A shot with no person in it stays empty of people: no hand reaches in, no one
  walks into frame. Still lifes move only by light, steam or a leaf stirring.
`.trim();

/**
 * Said right after the action, BEFORE the style fragment: the video model
 * weights the start of a prompt most, and it takes no negative prompt at all.
 *
 * Positive wording on purpose. "The person does not talk or move their lips",
 * appended at the end, left people visibly mouthing words; these models follow
 * a described state far better than a prohibition.
 */
export const MOUTH_GUARD =
  'The person keeps their lips gently closed the whole time and reacts only with their eyes, ' +
  'brows and a small smile; anything with a printed label stays still, facing the lens.';

/**
 * The counterpart for shots with nobody in them. The mouth guard used to go on
 * EVERY shot as "any person in frame keeps their lips closed" — and in empty
 * still lifes the word "person" was taken as an invitation: a man's face rose
 * into a shot of spinach and powder, a woman appeared behind a sachet, a hand
 * reached in to poke the pouch. An empty shot now says it is empty.
 */
export const EMPTY_SCENE_GUARD =
  'The scene contains no people and no hands; nobody and nothing enters the frame. Only light, ' +
  'leaves or steam may move, very slightly.';

/**
 * Appended to EVERY animation prompt after the style fragment: what must stay
 * as it is, which is the part the model otherwise improvises.
 */
// "Apart from it" and "nothing else": the guard used to forbid outright what
// the action itself described — an unboxing's hands entering and its bag
// opening ran into "packaging keeps its shape; nothing appears".
export const MOTION_GUARD =
  'Only the described action happens. Apart from it, everything stays exactly as it is: packaging, ' +
  'products and labels keep their shape, colour and text; doors, drawers and lids stay as they ' +
  'are; liquids stay in their containers; nothing else appears or disappears.';

/**
 * Plain-language warnings for a motion prompt a human is about to approve.
 * The same failures MOTION_RULES steers the planner away from — caught here
 * for prompts written before those rules, or typed by hand at the review.
 */
const WARNINGS: { re: RegExp; say: string }[] = [
  {
    re: /\bcamera\b[^.]*\b(tilt|pan|push|pull|dip|follow|zoom|drift|nudge|creep|move|wobble)/i,
    say: 'Mentions a camera move — the model invents whatever it reveals. Describe only the action.',
  },
  {
    re: /\b(talk|talks|talking|speak|says|saying|mouth|lip)/i,
    say: 'Asks the person to talk — the clip is silent, so the lips will not match the voiceover.',
  },
  {
    re: /\b(pour|pours|spill|splash|drip|slides? down|sludge slides)/i,
    say: 'Moves a liquid — video models overdo fluids (a drink ended up on the floor).',
  },
  {
    re: /\b(exhale|exhales|sigh|sighs|yawn|yawns|laugh|laughs|breath)/i,
    say: 'A sigh, exhale, yawn or laugh opens the mouth — use a look or a closed-lip smile.',
  },
  {
    re: /\b(turn|turns|rotate|rotates|spin|spins|flip|flips|tilt|tilts|twist|twists|squeeze)\b[^.]*\b(pouch|pack|bag|sachet|box|bottle|jar|label|packet)/i,
    say: 'Moves a labelled product — the model redraws the label and the text garbles. Hold it still.',
  },
  {
    re: /\b(tumble|tumbles|fall|falls|drop|drops|roll|rolls|shift|shifts|scatter)/i,
    say: 'Makes an object fall or move on its own — small products lose their shape. Keep them still.',
  },
];

export function motionWarnings(subject: string): string[] {
  return WARNINGS.filter((w) => w.re.test(subject)).map((w) => w.say);
}

/**
 * Said to the video model on every clip (lib/providers/index.ts videoProviderFor). In-shot jumps
 * seen on the clones: Veo hard-cutting to the end frame, and the product's lettering switching to
 * other letters mid-clip ("PLAYER 00" for most of a Rays turn, then "DÍAZ 2" on the last frame;
 * a made-up "ICANE 15" back, 2026-12-07).
 */
export const NO_CUT_GUARD =
  'One continuous shot from the first frame to the last, filmed in a single take: no cut, no jump, no flash, no fade and no ' +
  'change of camera angle. The product stays the very same product all the way through: every name, number, logo and patch ' +
  'on each of its sides keeps its exact letters, digits and look, and never turns into other letters or numbers.';

/** The extra line for a clip that also gets an end frame. */
export const NO_CUT_END_GUARD =
  'The clip reaches its final frame through that one continuous motion, arriving there smoothly — never a sudden switch to it at the end.';

/** The prompt with the no-cut guard added once (a prompt that has it already is left as is). */
export function withNoCutGuard(prompt: string, endFrame: boolean): string {
  if (prompt.includes(NO_CUT_GUARD.slice(0, 40))) return prompt;
  const base = prompt.trim().replace(/\.*$/, '.');
  return [base, NO_CUT_GUARD, endFrame ? NO_CUT_END_GUARD : ''].filter(Boolean).join(' ');
}
