/**
 * Sanity checks for the domain layer. Run: npm run verify:domain
 *
 * The credit model is vendor list price × markup. The first block below pins it
 * to the vendors' own published figures, so a wrong token formula or a typo in a
 * rate shows up here rather than on an invoice.
 */
import {
  estimateRegen,
  estimateNewClip,
  estimateRun,
  expectedTrueCost,
  llmUsd,
} from '../lib/domain/pricing';
import { currentPriceSheet, videoUsdPerSecond } from '../lib/domain/priceSheet';
import { segmentAudio } from '../lib/domain/segmenter';
import { estimateSpokenSeconds, RECOMMENDED_SPEED } from '../lib/domain/voices';
import type { GenLength, WordTiming } from '../lib/domain/types';
import {
  ALL_STYLES,
  CHARACTER_STYLES,
  EXPLAINER_STYLES,
  resolveStyleId,
  CHARACTER_OFF,
  EXPLAINER_OFF,
  EXPLAINER_AUTO,
} from '../lib/domain/styles';
import { appOf, FAL_IMAGE_MODEL, FAL_IMAGE_EDIT_MODEL, FAL_VIDEO_MODEL } from '../lib/providers/fal';
import { composeAnimationPrompt, referenceGuide } from '../lib/domain/compose';
import { normalisePlan } from '../lib/social/analyze';
import { imageModelLabel } from '../lib/domain/modelLabel';
import { MOUTH_GUARD, MOTION_GUARD, EMPTY_SCENE_GUARD } from '../lib/domain/motion';
import { classifyVendorError, vendorOf } from '../lib/domain/vendorErrors';
import { retryRateLimited } from '../lib/providers/retry';

let failures = 0;
function check(label: string, actual: number, expected: number, tol = 0.005) {
  const ok = Math.abs(actual - expected) <= tol;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(46)} got ${actual}  want ${expected}`);
}

// ── Vendor prices ────────────────────────────────────────────────────────────
//
// fal publishes Seedance 2.0 per SECOND ($0.3034 at 720p, $0.682 at 1080p) as
// well as per token. Pricing here is computed from the token formula, so these
// two figures are an independent check that the formula is the one fal bills.
console.log('\n── vendor list prices ──');
const S2 = 'bytedance/seedance-2.0/image-to-video';
const S15 = 'fal-ai/bytedance/seedance/v1.5/pro/image-to-video';
check('seedance 2.0 @720p, $/s (fal publishes 0.3034)', +videoUsdPerSecond(S2, '720p').toFixed(4), 0.3034, 0.002);
check('seedance 2.0 @1080p, $/s (fal publishes 0.682)', +videoUsdPerSecond(S2, '1080p').toFixed(4), 0.682, 0.002);
check(
  'seedance 1.5 pro @720p, 5s no audio (fal: ~0.26 with)',
  +(videoUsdPerSecond(S15, '720p') * 5).toFixed(4),
  0.13,
  0.001,
);
check(
  'an unpriced video model throws, never prices at 0',
  (() => {
    try {
      videoUsdPerSecond('someone/new-model', '720p');
      return 0;
    } catch {
      return 1;
    }
  })(),
  1,
);

const sheet = currentPriceSheet();
console.log(`   sheet (verify:domain loads no .env, so these are the code defaults): tts ${sheet.basis.tts} · image ${sheet.basis.image} · video ${sheet.basis.video} · markup ${sheet.markup}`);

check(
  'claude opus 5: 1M in + 1M out = $30',
  llmUsd({ inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 0, cacheCreationTokens: 0 }, sheet.llm),
  30,
  0.0001,
);
check(
  'claude opus 5: a cache read is a tenth of an input',
  llmUsd({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1e6, cacheCreationTokens: 0 }, sheet.llm),
  0.5,
  0.0001,
);

console.log('\n── markup and composition ──');
const at1 = { ...sheet, markup: 1 };
const at2 = { ...sheet, markup: 2 };
check(
  'frame + video costs exactly one image more than video only',
  +(estimateRegen('frame_and_video', 5, at1) - estimateRegen('video_only', 5, at1)).toFixed(3),
  at1.imageUsd,
  0.001,
);
check('markup 2 doubles a re-roll', estimateRegen('frame_and_video', 5, at2), +(2 * estimateRegen('frame_and_video', 5, at1)).toFixed(3), 0.002);
check('markup 2 doubles a new clip', estimateNewClip(5, at2), +(2 * estimateNewClip(5, at1)).toFixed(3), 0.002);

const observedRun = {
  audioSeconds: 45,
  scriptChars: 700,
  genLengths: Array<GenLength>(9).fill(5),
  endFrameCount: 0,
};
const quoted = estimateRun(observedRun, at1);
const settledRun = estimateRun({ ...observedRun, plannerUsd: 0.1 }, at1);
check(
  'a measured planner cost replaces the estimate',
  +(settledRun.total - quoted.total).toFixed(3),
  +(0.1 - at1.plannerEstimateUsd).toFixed(3),
  0.002,
);
console.log('   a 45s ad, 9 × 5s clips, at markup 1:');
for (const l of quoted.lines) {
  console.log(`     ${l.label.padEnd(12)} ${String(l.credits).padStart(7)}   ${l.detail}`);
}
console.log(`   quoted ${quoted.total}  ->  with a 1-in-10 re-roll rate ${expectedTrueCost(observedRun, at1)}`);

console.log('\n── Segmenter ──');
const SCRIPT = [
  'How does a 47 year old mum of three have more energy at 4pm than her 22 year old daughter?',
  "It's not coffee.",
  'She quit two years ago because it was making the afternoon crash worse, not better.',
  "It's not the gym.",
  'She trains twice a week, same as she has for a decade.',
  "And it's not hormone therapy.",
  "She's never been near a prescription for it.",
  'What she changed was smaller than all three of those, and it takes her about four seconds a day.',
].join(' ');

// Synthesise word timings at the rate a 1.1x read actually lands on.
const WPS = 2.6 * RECOMMENDED_SPEED;
const words: WordTiming[] = SCRIPT.split(/\s+/).map((word, i) => ({
  word,
  start: +(i / WPS).toFixed(3),
  end: +((i + 1) / WPS).toFixed(3),
}));

const plan = segmentAudio(words);
console.log(`   script      ${words.length} words`);
console.log(`   wizard est. ${estimateSpokenSeconds(SCRIPT, RECOMMENDED_SPEED)}s   actual master ${plan.audioSeconds}s`);
console.log(`   segments    ${plan.segments.length}`);
console.log(`   generated   ${plan.generatedSeconds}s for ${plan.audioSeconds}s of audio ` +
  `(${Math.round((plan.generatedSeconds / plan.audioSeconds - 1) * 100)}% paid-for waste)`);
console.log('');
for (const s of plan.segments) {
  console.log(
    `     ${s.id.padEnd(8)} ${String(s.startS).padStart(6)}s-${String(s.endS).padEnd(6)}s ` +
      `${String(s.durationS.toFixed(2)).padStart(5)}s  gen ${s.genLength}s  ${s.text.slice(0, 58)}`,
  );
}

const over = plan.segments.filter((s) => s.durationS > 8);
check('no segment exceeds the 8s model ceiling', over.length, 0);
const runts = plan.segments.filter((s) => s.durationS < 1.6);
check('no runt segments', runts.length, 0);
const covered = plan.segments.reduce((a, s) => a + s.durationS, 0);
check('segments tile the audio with no gaps', +covered.toFixed(1), +plan.audioSeconds.toFixed(1), 0.05);
check('roles: exactly one hook run at the front', plan.segments[0].role === 'hook' ? 1 : 0, 1);
check('roles: last segment is the CTA', plan.segments[plan.segments.length - 1].role === 'cta' ? 1 : 0, 1);

// ── fal queue URL contract ───────────────────────────────────────────────────
//
// fal submits to the full model path but addresses every follow-up call by app
// id, with the route dropped. Getting this wrong returns 405 with an EMPTY body
// on the status poll — after the generation was already submitted and billed —
// and only for models that HAVE a route, so a plain model keeps working and the
// failure reads like an auth or schema problem. Both models this pipeline uses
// have a route. Free to check, expensive to discover.
console.log('\n── fal queue URL contract ──');

check(
  'a plain model is its own app',
  appOf('fal-ai/nano-banana') === 'fal-ai/nano-banana' ? 1 : 0,
  1,
);
check(
  'an image route drops to its app',
  appOf('fal-ai/nano-banana/edit') === 'fal-ai/nano-banana' ? 1 : 0,
  1,
);
check(
  'a video route drops to its app',
  appOf('bytedance/seedance-2.0/image-to-video') === 'bytedance/seedance-2.0' ? 1 : 0,
  1,
);
// Verified live: a six-segment path still answers on its two-segment app, so
// the rule is "owner/app", not "strip the last segment".
check(
  'a deep path still resolves to owner/app',
  appOf('fal-ai/bytedance/seedance/v1.5/pro/image-to-video') === 'fal-ai/bytedance' ? 1 : 0,
  1,
);
check(
  'the configured models all resolve to a 2-segment app',
  [FAL_IMAGE_MODEL, FAL_IMAGE_EDIT_MODEL, FAL_VIDEO_MODEL].every(
    (m) => appOf(m).split('/').length === 2,
  )
    ? 1
    : 0,
  1,
);

// ── Style library and axis resolution ────────────────────────────────────────
//
// A style belongs to one library and declares which axes it serves, so the two
// pickers are derived rather than maintained. Both axes can be switched off —
// but not at once, and that pair has to fail loudly rather than silently
// drawing people in a style nobody chose for them.
console.log('\n── style library ──');

check('every style id is unique', new Set(ALL_STYLES.map((s) => s.id)).size, ALL_STYLES.length);
check(
  'every style declares at least one axis',
  ALL_STYLES.filter((s) => s.groups.length === 0).length,
  0,
);
check(
  'the pickers are the library filtered, not a second copy',
  CHARACTER_STYLES.every((s) => s.groups.includes('character')) &&
    EXPLAINER_STYLES.every((s) => s.groups.includes('explainer'))
    ? 1
    : 0,
  1,
);
check(
  'looks that serve both axes appear in both pickers',
  ALL_STYLES.filter((s) => s.groups.length === 2).every(
    (s) => CHARACTER_STYLES.includes(s) && EXPLAINER_STYLES.includes(s),
  )
    ? 1
    : 0,
  1,
);

console.log('\n── axis resolution ──');

const CHAR = 'rubber-hose';
const EXPL = 'needle-felt';

check(
  'a character shot uses the character style',
  resolveStyleId('character', CHAR, EXPLAINER_OFF) === CHAR ? 1 : 0,
  1,
);
check(
  'explainer off falls back to the character style',
  resolveStyleId('explainer', CHAR, EXPLAINER_OFF) === CHAR ? 1 : 0,
  1,
);
check(
  'auto uses the planner choice',
  resolveStyleId('explainer', CHAR, EXPLAINER_AUTO, EXPL) === EXPL ? 1 : 0,
  1,
);
check(
  'auto with no planner choice falls back to the character style',
  resolveStyleId('explainer', CHAR, EXPLAINER_AUTO, null) === CHAR ? 1 : 0,
  1,
);
check(
  'character off draws even character shots in the explainer style',
  resolveStyleId('character', CHARACTER_OFF, EXPL) === EXPL ? 1 : 0,
  1,
);
check(
  'both axes off throws instead of guessing',
  (() => {
    try {
      resolveStyleId('character', CHARACTER_OFF, EXPLAINER_OFF);
      return 0;
    } catch {
      return 1;
    }
  })(),
  1,
);

// ── Every style template is safe to animate ──────────────────────────────────
//
// Each rule is a failure from a real run. A style added or edited later must
// not bring any of them back, so every template is checked, not a sample.
console.log('\n── style templates: motion ──');
{
  const TALKING = /\btalk|speak|lip|mouth(?!\s+closed)|facial movement/i;
  const CAMERA_MOVE = /\b(push|dolly|crane|pan|tilt|parallax|zoom|travel)/i;
  const noCamera = ALL_STYLES.filter((s) => !s.camera);
  check(
    `every style has a camera mode (${noCamera.map((s) => s.id).join(', ') || 'all set'})`,
    noCamera.length,
    0,
  );
  const talks = ALL_STYLES.filter((s) => TALKING.test(s.animationPrompt));
  check(
    `no style's motion asks people to talk (${talks.map((s) => s.id).join(', ') || 'none'})`,
    talks.length,
    0,
  );
  const lockedButMoving = ALL_STYLES.filter(
    (s) => s.camera === 'locked' && CAMERA_MOVE.test(s.animationPrompt),
  );
  check(
    `locked styles do not ask for a camera move (${lockedButMoving.map((s) => s.id).join(', ') || 'none'})`,
    lockedButMoving.length,
    0,
  );
  const sample = composeAnimationPrompt({ subject: 'She smiles at the pouch', styleId: 'self-filmed-ugc', hasPerson: true });
  const empty = composeAnimationPrompt({ subject: 'Light shifts across the pouch', styleId: 'studio-minimal', hasPerson: false });
  check(
    'the mouth guard sits right after the action, before the style',
    sample.indexOf(MOUTH_GUARD) === 'She smiles at the pouch. '.length ? 1 : 0,
    1,
  );
  check('the stability guard ends every motion prompt', sample.endsWith(MOTION_GUARD) ? 1 : 0, 1);
  // The word "person" in an empty still life invited one in (a face rose into a shot of spinach).
  check('an empty shot never mentions a person', !empty.includes(MOUTH_GUARD) && empty.includes(EMPTY_SCENE_GUARD) ? 1 : 0, 1);
  const subjectMoves = ALL_STYLES.filter((s) => /subject makes/i.test(s.animationPrompt));
  check(`no style asks a "subject" to move in a still life (${subjectMoves.map((s) => s.id).join(', ') || 'none'})`, subjectMoves.length, 0);
}

// ── Vendor errors: real messages seen in production, read as kinds ─────────
{
  console.log('\n── vendor errors ──');
  const cases: [string, string][] = [
    ['grok video 403: [xai/grok-imagine-video] [xai] {"code":"personal-team-blocked:spending-limit","error":"You have run out of credits or need a Grok subscription."}', 'quota'],
    ['grok video 429: [xai] {"code":"resource-exhausted","error":"Too many requests for team … Requests per Second (actual/limit): 2/2"}', 'rate_limited'],
    ['openai image 429: You exceeded your current quota, please check your plan and billing details. (insufficient_quota)', 'quota'],
    ['openai image 400: Invalid size \'1080x1920\'. Width and height must both be divisible by 16.', 'bad_request'],
    ['openai image 500: Internal Server Error', 'upstream'],
    ['fal request 1a2b timed out after 600s', 'timeout'],
    ['fal 401: Invalid API key', 'auth'],
    ['openai image 400: Your request was rejected as a result of our safety system.', 'content_policy'],
  ];
  for (const [message, want] of cases) {
    const got = classifyVendorError(message).code;
    check(`"${message.slice(0, 48)}…" reads as ${want} (got ${got})`, got === want ? 1 : 0, 1);
  }
  check('the vendor is named from the message', vendorOf(cases[0][0]) === 'Grok' && vendorOf(cases[2][0]) === 'OpenAI' ? 1 : 0, 1);
}

// ── Same set: an earlier shot in the same place is handed on as the set ────
{
  console.log('\n── same set ──');
  const guide = referenceGuide(['product', 'set']) ?? '';
  check('the set frame is named as the set, not the product', /image 2: an earlier shot .* keep its set/.test(guide) ? 1 : 0, 1);
  check('…and its framing is not to be copied', /framing, camera distance and angle.*not from that image/.test(guide) ? 1 : 0, 1);
  check('a set frame is not read as the person', /the person in this ad/.test(guide) ? 0 : 1, 1);

  const shots = [0, 1, 2, 3].map((index) => ({ index, startS: index, endS: index + 1 })) as never;
  const shot = (refIndex: number, sameSetAs: number | null) => ({
    method: 'replicate' as const, photoIndex: 0, detailPhotoIndex: null, swap: '', useEndFrame: false, photoMove: null,
    framePrompt: '', motionPrompt: '', hasPerson: false, overlayText: '', overlayPosition: 'top' as const,
    overlaySize: 'small' as const, refIndex, note: '', advice: '', sameSetAs,
  });
  const plan = normalisePlan(
    { photos: [], product: 'p', checklist: [], character: null, shots: [shot(0, null), shot(1, 0), shot(2, 3), shot(3, 9)] } as never,
    shots,
    1,
  );
  check('an earlier shot can lend its set', plan.shots[1].sameSetAs === 0 ? 1 : 0, 1);
  check('a later shot cannot (its frame is not drawn yet)', plan.shots[2].sameSetAs === null ? 1 : 0, 1);
  check('a shot that does not exist cannot', plan.shots[3].sameSetAs === null ? 1 : 0, 1);
}

// ── The run page names the model that actually drew the frames ─────────────
{
  console.log('\n── image model label ──');
  const label = (imageModel: string | null, imageProvider: string | null = null) =>
    imageModelLabel({ imageModel, imageProvider });
  check('the recorded model is named exactly', label('openai:gpt-image-2.5-sunburst') === 'gpt-image-2.5-sunburst' ? 1 : 0, 1);
  check('a model id nobody says aloud gets its usual name', label('fal:fal-ai/nano-banana') === 'Nano Banana' ? 1 : 0, 1);
  check('…including the pro edit model', label('fal:fal-ai/nano-banana-pro/edit') === 'Nano Banana Pro' ? 1 : 0, 1);
  check('a name without a vendor prefix still reads', label('mock-image') === 'Mock images' ? 1 : 0, 1);
  // The bug this replaces: a run that left the model to the environment was
  // captioned "Nano Banana" whatever had drawn it.
  check('an older run that followed the default claims nothing', label(null, null) === null ? 1 : 0, 1);
  check('…and is never called Nano Banana on a guess', /nano/i.test(label(null, null) ?? '') ? 0 : 1, 1);
  check('an explicit wizard choice is still known', label(null, 'openai') === 'OpenAI' ? 1 : 0, 1);
  check('the recorded model wins over the wizard column', label('fal:fal-ai/nano-banana', 'openai') === 'Nano Banana' ? 1 : 0, 1);
}

(async () => {
  // A rate limit is retried until it clears; an empty account is not retried at all.
  let calls = 0;
  const flaky = await retryRateLimited('test', async () => {
    calls++;
    if (calls < 3) throw new Error('fal 429: rate limit exceeded');
    return 'ok';
  }, { baseMs: 5 });
  check('a 429 rate limit is retried until it succeeds', flaky === 'ok' && calls === 3 ? 1 : 0, 1);
  let quotaCalls = 0;
  await retryRateLimited('test', async () => {
    quotaCalls++;
    throw new Error('openai image 429: insufficient_quota');
  }, { baseMs: 5 }).catch(() => {});
  check('an out-of-credits 429 is not retried', quotaCalls, 1);

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}\n`);
  process.exit(failures === 0 ? 0 : 1);
})();
