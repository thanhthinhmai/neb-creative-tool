/** Reading and writing a copied shot's motion text: what moves, and the camera. Plain functions, no imports. */

/**
 * A planned motion text says what moves first and the camera last, on its own: "… Camera: a slow
 * push-in, about 12% closer." (analyze.ts normalisePlan joins the plan's two fields so). The edit
 * and the prompt then take the camera out exactly, where word lists guessed: "water pours into
 * the glass" and "a hand tilts the bottle" were dropped as camera talk (review, 2026-12-25).
 */
const CAMERA_LINE = /(?:^|\s)Camera:\s/;
/** Said to every step that rewrites a motion text. */
export const CAMERA_LINE_RULE =
  'Keep the text in two parts: first what moves in the scene, with no camera in it ("Nothing moves." when nothing does), then "Camera:" and the camera move alone, last.';

export function joinMotion(action: string, camera: string | null | undefined): string {
  const a = action.trim();
  const c = (camera ?? '').trim().replace(/^Camera:\s*/i, '');
  return c && !CAMERA_LINE.test(a) ? [a || 'Nothing moves.', 'Camera: ' + c].join(' ') : a;
}

/** "Turns to face the camera" is the product's move, not the camera's. */
const AT_CAMERA = /\b(?:fac(?:e|es|ing)|to|towards?|at)\s+(?:the\s+)?camera\b/gi;
/** Certainly the camera's own move. */
const CAMERA_SURE = /\bcamera\b|\bpush(?:es|ing)?[- ]?in\b|\bpull(?:s|ing)?[- ]?out\b|\bzoom|\bdolly|\bcreeps? in\b|\bin frame\b/i;
/** The camera's, unless somebody in the shot does it (a hand tilts a bottle, brings it closer). */
const CAMERA_MAYBE = /\btilt|\bframing\b|\b(?:grow|closer)/i;
/** What only a camera's move does to the picture: parts leaving or filling the frame, a pace with no actor. */
const SEEN_MOVING = /\bframe\b|\bedges?\b|\b(?:off|out of) the (?:top|bottom|left|right)\b|\bcreep|\bfast part\b|\bquick move\b|\bcloser\b|\blarger\b|\bview\b|\bclose-?up\b|\bease out\b|\bshot starts\b/i;
/** Somebody or something acting in the shot. */
const ACTS = /\b(?:hands?|fingers?|fingertips?|thumbs?|arms?|person|man|woman|needle|roller|steamer|scissors|brush|cloth|smoke|flames?|candles?)\b/i;

const sentencesOf = (text: string) => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
/** What a sentence rules out, left out: "turns to show its back with no camera move" still turns. */
const withoutNegated = (text: string) => text.replace(/\b(?:no|not|never|nothing|without)\b[^,.;!?]*/gi, ' ');
const namesCamera = (text: string) => {
  const t = text.replace(AT_CAMERA, '');
  const maybe = t.search(CAMERA_MAYBE);
  return CAMERA_SURE.test(t) || (maybe >= 0 && !ACTS.test(t.slice(0, maybe)));
};
/** The product turns or settles into place. */
export const productMoves = (text: string) => /\b(?:turns|rotates|swings|settles|straightens|drops)\b/i.test(withoutNegated(text));

const RESTS = /\b(?:lies|holds?|hangs?|stays?|rests?|stands?|sits?|does not|do not|never|no|not|nothing|none|movement is small)\b/i;
/** Nothing at all happens in it: every part of every sentence rests or rules something out. */
export const nothingHappens = (text: string) =>
  !ACTS.test(withoutNegated(text)) && !productMoves(text) && sentencesOf(text).every((s) => s.replace(/small and slow/i, 'small').split(/\s+(?:and|while|but|then|as)\s+/i).every((p) => RESTS.test(p)));

/** The shot's own light changes: then it is not asked to hold. */
export const LIGHT_MOVES = /\b(?:light|lights|sun|sunlight|neon|candles?|flames?|shadows?|glow|glare|flicker\w*|shimmer\w*|gleam\w*|glint\w*|reflections?)\b/i;

/**
 * What moves in the shot, its camera move left out: that one is made in the edit. Named and
 * then forbidden ("a push-in of 11%… the camera is locked off"), the model still made it — 11,
 * 31 and 23% on the three such shots of one video — and the edit added its own on top (2026-12-24).
 *
 * A text with a "Camera:" part is cut there. One without (an older plan, words typed by hand)
 * loses only what is clearly the camera's: an action kept by mistake costs less than one lost.
 */
export function withoutCamera(subject: string): string {
  const at = subject.search(CAMERA_LINE);
  const planned = at >= 0;
  const kept = sentencesOf(planned ? subject.slice(0, at) : subject)
    .map((sentence) => {
      if (!namesCamera(withoutNegated(sentence))) return planned || ACTS.test(sentence) || !SEEN_MOVING.test(sentence) ? sentence : '';
      // Its camera part goes; what somebody does, or what happens "while" it moves, stays.
      const [first, ...rest] = sentence.replace(/[.!?]+$/, '').split(/(\s+while\s+|\s+as\s+(?=(?:the|a|an)\s)|\s+and\s+(?=(?:the|a|an|his|her|their)\s)|,\s+)/i);
      const parts = [{ joint: '', text: first }];
      for (let i = 0; i + 1 < rest.length; i += 2) parts.push({ joint: rest[i].trim().toLowerCase(), text: rest[i + 1] });
      const left = parts
        .filter((p) => !namesCamera(p.text) && p.text.trim().split(/\s+/).length >= 4 && (ACTS.test(p.text) || (/^(?:while|as|and)$/.test(p.joint) && !SEEN_MOVING.test(p.text))))
        .map((p) => p.text.trim().replace(/^(?:and|while|as)\s+/i, ''));
      return left.length ? left.map((p) => p[0].toUpperCase() + p.slice(1)).join('. ') + '.' : '';
    })
    .filter(Boolean)
    .join(' ');
  return kept || 'The product holds still.';
}

/** The product ends in another state: turned, opened, unwrapped, put together. */
const CHANGES =
  /\b(?:turn(?:s|ed|ing)?|rotat(?:es|ed|ing)|twist(?:s|ed|ing)?|spin(?:s|ning)?|spun|flip(?:s|ped|ping)?|swing(?:s|ing)?|(?:un)?fold(?:s|ed|ing)?|(?:un)?wrap(?:s|ped|ping)?|(?:un)?zip(?:s|ped|ping)|unbox(?:es|ed|ing)?|(?:un)?screw(?:s|ed|ing)|unroll(?:s|ed|ing)?|peel(?:s|ed|ing)?)\b/i;
const PART = '(?:jersey|shirt|garment|product|hoodie|vest|shoe|bag|box|bottle|jar|case|watch|necklace|clasp|lid|cap|cover|pouch|drawer|door|it)';
/** A hand takes the product, or a part of it, somewhere: "lifts the lid", not "moves over the jersey". */
const TAKES = new RegExp(
  '\\b(?:lifts?|lifting|pulls?|pulling|lowers?|lowering|raises?|raising|opens?|opening|closes?|closing|puts?|putting|places?|placing|takes?|taking|removes?|removing|moves?|attaches|inserts?)\\s+' +
    '(?:(?!(?:over|across|along|towards?|down|up|on|onto|from|to|around|above|near|past|into|in|at)\\b)[\\w\'-]+\\s+){0,4}' + PART + '\\b',
  'i',
);
const TAKEN = new RegExp('\\b' + PART + '\\b[^,.]{0,20}\\b(?:is|are|gets?)\\s+(?:being\\s+)?(?:lifted|raised|lowered|opened|closed|pulled|removed|taken|put|placed)\\b', 'i');

/** Whether the words have the product end in another state than it starts (used where the plan did not say). */
export function productChangesIn(motion: string): boolean {
  const said = withoutNegated(withoutCamera(motion));
  return CHANGES.test(said) || TAKES.test(said) || TAKEN.test(said);
}
