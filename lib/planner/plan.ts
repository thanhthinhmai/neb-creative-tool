import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { ScenePlan } from './schema';
import { MOTION_RULES } from '../domain/motion';
import {
  ALL_STYLES,
  EXPLAINER_STYLES,
  getStyle,
  EXPLAINER_AUTO,
  EXPLAINER_OFF,
  CHARACTER_OFF,
} from '../domain/styles';
import type { PlannedSegment } from '../domain/segmenter';
import { claudeCodeStructured, viaClaudeCode } from '../claudeCode/structured';
import { anthropicClient, claudeModel, refusalFallback } from '../anthropic';


function client(): Anthropic {
  // Resolves ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or an `ant auth login` profile.
  return anthropicClient();
}

/**
 * The style library, rendered once into a stable block.
 *
 * This is deliberately the FIRST thing in the system prompt and is byte-identical
 * on every request, so it sits in front of the cache breakpoint. It is the
 * largest stable chunk we send; everything volatile (this run's script, brief,
 * segments) goes in the user turn, after it.
 */
function styleLibraryBlock(): string {
  // One pass over one library. Most styles now serve both axes, so rendering a
  // CHARACTER list and an EXPLAINER list would send those looks twice — the
  // same long framePrompt duplicated inside the cached system prompt. Say which
  // axes each serves instead.
  return (
    'STYLE LIBRARY (the "axes" field says which shot types a style may be used for)\n' +
    ALL_STYLES.map(
      (s) =>
        `  - id: ${s.id}\n` +
        `    name: ${s.name}\n` +
        `    axes: ${s.groups.join(', ')}\n` +
        `    look: ${s.framePrompt}\n` +
        `    motion tolerance: ${s.motionTolerance}`,
    ).join('\n')
  );
}

const SYSTEM_RULES = `
You are the shot planner for a direct-response video ad pipeline. You turn a
finished voiceover script into a shot plan.

HARD CONSTRAINTS — violating any of these breaks the pipeline:

1. Timing is already decided. The segment list you receive comes from the actual
   generated audio. You must return exactly one entry per supplied segment key,
   with the same keys, and no others. Never propose merging, splitting, adding
   or reordering segments.

2. framePrompt describes SUBJECT and COMPOSITION only. The art style is appended
   automatically from the chosen preset. Writing style words into framePrompt
   double-applies them and corrupts the look. Never name a style, medium,
   render engine, artist, film stock or lens brand.

3. animationPrompt describes MOTION only, in one sentence: ONE subject action,
   and nothing about the camera. These are 3-8 second clips generated from a
   still; large motion, multiple actions or scene changes fail. Every one of
   these motion rules is a real failure — follow them exactly:
${MOTION_RULES}

4. Character consistency is achieved by repetition, not by memory. Every
   character gets one concrete physical description in the characters list, and every
   framePrompt featuring them restates that description verbatim. Do not
   paraphrase it between shots.

5. needsEndFrame costs an extra image. Reserve it for shots with a genuine
   required ending state — a reveal, a transformation, a match cut. Roughly one
   segment in ten, often zero.

CRAFT GUIDANCE:

- The hook segment must be visually arresting on its own, muted, in the first
  second. Assume no sound and no context.
- Alternate character shots and explainer shots so the ad breathes. A run of
  four character shots in a row is monotonous; so is four diagrams.
- A shot marked productInShot must be able to show the product plausibly. Do
  not force the product into a shot where it makes no sense — the CTA and one
  or two body shots are usually enough.
- Mark ONE shot productHero: the pack shot where the product itself is the
  subject, nobody in frame, usually at or just before the CTA. It is built from
  the brand's own photograph rather than generated, so the packaging and its
  text are real. Set shotType "explainer", characterKey null and productInShot
  true on it, and write framePrompt as the composition you would photograph.
  Mark none if no product photograph was supplied.
- Prefer shots whose motion suits the style's motion tolerance: low-tolerance
  styles (claymation, watercolour, comic print) get near-static shots with a
  slow camera; high-tolerance styles can carry real action.
- Explainer shots carry the mechanism claims. When the script explains how
  something works inside the body or inside the product, that is an explainer
  shot, not a person talking.
`.trim();

export interface PlanRequest {
  script: string;
  brief?: string | null;
  characterStyleId: string;
  explainerOverride: string;
  aspectRatio: string;
  segments: PlannedSegment[];
  /** Human-readable notes about uploaded reference images, if any. */
  referenceNotes?: string[];
}

export interface PlanResult {
  plan: ScenePlan;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
  };
  /** Planned on the Claude plan (Claude Code), not the API key: nothing billed per call. */
  onPlan?: boolean;
}

function buildUserMessage(req: PlanRequest): string {
  const charStyle = getStyle(req.characterStyleId);
  const characterOff = req.characterStyleId === CHARACTER_OFF;

  // With the character axis off the ad has no people in it at all, so the
  // planner must not invent any — otherwise it plans character shots that have
  // no style to be drawn in.
  const characterLine = characterOff
    ? 'Character style: OFF — this ad has NO character shots. Classify every ' +
      'segment as "explainer" and return an empty characters array. Carry the ' +
      'story with mechanism, product and abstract imagery only.'
    : `Character style: ${charStyle?.name ?? req.characterStyleId} (id: ${req.characterStyleId}, motion tolerance: ${charStyle?.motionTolerance ?? 'medium'})`;

  const explainerLine =
    req.explainerOverride === EXPLAINER_OFF
      ? 'Explainer style: OFF — explainer shots reuse the character style. Always return null for explainerStyleId.'
      : req.explainerOverride === EXPLAINER_AUTO
        ? 'Explainer style: AUTO — you choose the single best explainer style id for this script and set it on every explainer segment. Use the SAME id for all of them.'
        : `Explainer style: locked to "${req.explainerOverride}". Always return null for explainerStyleId.`;

  const segmentLines = req.segments
    .map(
      (s) =>
        `  ${s.id} | ${s.role} | ${s.durationS.toFixed(2)}s | "${s.text}"`,
    )
    .join('\n');

  return [
    `Aspect ratio: ${req.aspectRatio} (compose for this frame — vertical means tight, centred subjects).`,
    characterLine,
    explainerLine,
    '',
    req.brief?.trim()
      ? `CLIENT BRIEF (follow it exactly where it is specific, use your judgement elsewhere):\n${req.brief.trim()}`
      : 'CLIENT BRIEF: none supplied — make the calls yourself.',
    '',
    req.referenceNotes?.length
      ? `REFERENCE IMAGES SUPPLIED:\n${req.referenceNotes.map((n) => `  - ${n}`).join('\n')}\n` +
        // A product's notes are the user's facts. "A green sachet with a yellow
        // bear face" drew an emoji bear and no wordmark (Grüns); the pack's
        // printing spelled out in the prompt is what the image model copies.
        'Notes on a product are FACTS from the user. Every frame prompt that shows the product spells its printing out from them — the brand name and label text exactly as written, the logo as described, the colours — never a loose summary ("a green sachet with a bear face").'
      : 'REFERENCE IMAGES SUPPLIED: none.',
    '',
    'FULL SCRIPT (for context — do not re-segment it):',
    req.script.trim(),
    '',
    `SEGMENTS — return exactly ${req.segments.length} entries, these keys, this order:`,
    'key | role | duration | line',
    segmentLines,
  ].join('\n');
}

/**
 * Deterministic stand-in for the planner, selected with PLANNER=mock.
 *
 * Exists for the same reason the media mocks do: the queue, state machine,
 * credit ledger and UI all need exercising far more often than the planner
 * does, and none of that work should require an API key or cost a cent.
 * Alternates shot types and threads one character through, so continuity
 * chaining and the two-axis style resolver both get hit.
 */
function mockPlan(req: PlanRequest): ScenePlan {
  const character = {
    key: 'main-woman',
    description:
      'A woman in her late forties, shoulder-length auburn hair, warm complexion, ' +
      'cream knit sweater and dark jeans',
  };
  return {
    visualBrief:
      'Mock brief: a warm domestic world in soft afternoon light, muted earth palette, ' +
      'one recurring character, cutting between her day and the mechanism inside her body.',
    characters: [character],
    segments: req.segments.map((s, i) => {
      // The CTA is the pack shot: product as subject, nobody in frame. This is
      // the shot the real planner is asked to mark, so the mock marks it too —
      // otherwise the whole reference-photo path would never run in tests.
      const productHero = s.role === 'cta';
      const explainer = productHero || i % 3 === 2;
      return {
        key: s.id,
        shotType: explainer ? ('explainer' as const) : ('character' as const),
        explainerStyleId:
          explainer && req.explainerOverride === EXPLAINER_AUTO ? 'cinematic-claymation' : null,
        characterKey: explainer ? null : character.key,
        // The pack shot, plus one body shot that shows the product without
        // being about it — the two cases the real planner is asked for, and the
        // two the reference plumbing has to handle differently.
        productInShot: productHero || i === req.segments.length - 2,
        productHero,
        framePrompt: productHero
          ? 'The product standing on a clean surface, centred, lit softly from the front'
          : explainer
          ? `A cross-section showing the mechanism described by: ${s.text.slice(0, 90)}`
          : `She sits at a kitchen counter, mid-thought, as the line lands: ${s.text.slice(0, 90)}`,
        animationPrompt: explainer
          ? 'Particles drift through the cross-section as the camera pushes slowly inward'
          : 'She shifts her weight and glances toward the window; the camera drifts a few inches left',
        needsEndFrame: i > 0 && i % 10 === 0,
      };
    }),
  };
}

export async function planScenes(req: PlanRequest): Promise<PlanResult> {
  if ((process.env.PLANNER ?? '') === 'mock') {
    const plan = mockPlan(req);
    validatePlan(plan, req);
    return {
      plan,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
    };
  }

  const model = claudeModel();
  if (await viaClaudeCode()) {
    const { parsed: plan, usage } = await claudeCodeStructured({
      model,
      system: `${SYSTEM_RULES}

STYLE LIBRARY

${styleLibraryBlock()}`,
      content: buildUserMessage(req),
      format: zodOutputFormat(ScenePlan),
      task: 'planner',
      // The rules and the style library repeat word for word on every plan: worth the cache.
      cache: true,
    });
    validatePlan(plan, req);
    return { plan, usage, onPlan: true };
  }

  // Streamed, not a plain create(). A 25-segment plan is a long generation with
  // adaptive thinking in front of it, and the SDK refuses a non-streaming
  // request whose max_tokens could outlive the HTTP timeout. finalMessage()
  // still carries parsed_output, so structured output is unaffected.
  const response = await client()
    .beta.messages.stream({
      model,
      max_tokens: 32000,
      ...refusalFallback(model),
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high', format: zodOutputFormat(ScenePlan) },
      system: [
        // Stable prefix — cached. Style library first, rules second; both are
        // byte-identical across every run, which is what makes the cache hit.
        {
          type: 'text',
          text: `${SYSTEM_RULES}\n\nSTYLE LIBRARY\n\n${styleLibraryBlock()}`,
          cache_control: { type: 'ephemeral', ttl: '1h' },
        },
      ],
      messages: [{ role: 'user', content: buildUserMessage(req) }],
    })
    .finalMessage();

  if (response.stop_reason === 'refusal') throw new Error('The planner declined this request.');
  const plan = (response as unknown as { parsed_output?: ScenePlan | null }).parsed_output;
  if (!plan) throw new Error('Planner returned no parseable plan');

  validatePlan(plan, req);

  return {
    plan,
    usage: {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      cacheCreationTokens: response.usage.cache_creation_input_tokens ?? 0,
    },
  };
}

/**
 * Structured output guarantees the SHAPE, not the semantics. These are the
 * invariants the rest of the pipeline depends on, so check them here where the
 * error is still cheap and legible — not three stages later when 20 image jobs
 * have already been submitted.
 */
export function validatePlan(plan: ScenePlan, req: PlanRequest): void {
  const wanted = req.segments.map((s) => s.id);
  const got = plan.segments.map((s) => s.key);

  if (got.length !== wanted.length) {
    throw new Error(`Planner returned ${got.length} segments, expected ${wanted.length}`);
  }
  const missing = wanted.filter((k) => !got.includes(k));
  const extra = got.filter((k) => !wanted.includes(k));
  if (missing.length || extra.length) {
    throw new Error(
      `Planner segment keys do not match. missing=[${missing.join(', ')}] unexpected=[${extra.join(', ')}]`,
    );
  }

  // With the character axis off there is no style for a person to be drawn in,
  // so a character shot here is unrenderable. Catch it at the plan boundary
  // rather than letting resolveStyleId quietly fall back to a style the user
  // did not pick for people.
  if (req.characterStyleId === CHARACTER_OFF) {
    const people = plan.segments.filter((s) => s.shotType === 'character');
    if (people.length) {
      throw new Error(
        `Character style is off but the planner returned ${people.length} character shot(s): ` +
          people.map((s) => s.key).join(', '),
      );
    }
  }

  const charKeys = new Set(plan.characters.map((c) => c.key));
  for (const s of plan.segments) {
    if (s.shotType === 'character' && !s.characterKey) {
      throw new Error(`Segment ${s.key} is a character shot with no characterKey`);
    }
    if (s.productHero && (!s.productInShot || s.characterKey)) {
      throw new Error(
        `Segment ${s.key} is marked productHero but is not a product-only shot ` +
          `(productInShot=${s.productInShot}, characterKey=${s.characterKey ?? 'null'})`,
      );
    }
    if (s.characterKey && !charKeys.has(s.characterKey)) {
      throw new Error(`Segment ${s.key} references unknown character "${s.characterKey}"`);
    }
    if (s.explainerStyleId) {
      if (req.explainerOverride !== EXPLAINER_AUTO) {
        throw new Error(`Segment ${s.key} set explainerStyleId but the override is not "auto"`);
      }
      if (!EXPLAINER_STYLES.some((e) => e.id === s.explainerStyleId)) {
        throw new Error(`Segment ${s.key} chose unknown explainer style "${s.explainerStyleId}"`);
      }
    }
  }
}
