import { z } from 'zod';

/**
 * What the planner is allowed to decide.
 *
 * Note what is ABSENT: timing. Start, end and duration are already fixed by
 * the segmenter from the audio master, and the model never sees them as
 * editable. It receives the segment list and fills in creative fields only.
 * Letting an LLM choose timing is how AI video tools end up out of sync with
 * their own narration.
 */
export const PlannedCharacter = z.object({
  key: z
    .string()
    .describe('Stable kebab-case identifier, e.g. "main-woman". Reused across every segment.'),
  description: z
    .string()
    .describe(
      'A full physical description: age, build, hair, clothing, distinguishing features. ' +
        'This text is pasted into every frame prompt featuring this character, so it must be ' +
        'concrete and repeatable. No story, no emotion — appearance only.',
    ),
});

export const PlannedSegmentFields = z.object({
  key: z.string().describe('Must exactly match one of the segment keys supplied in the request.'),
  shotType: z
    .enum(['character', 'explainer'])
    .describe(
      'character = a person is on screen. explainer = a mechanism, anatomy, product cutaway ' +
        'or abstract diagram with no person.',
    ),
  explainerStyleId: z
    .string()
    .nullable()
    .describe(
      'Only set this when the request says the explainer style is "auto" AND shotType is ' +
        '"explainer". Otherwise null. Must be one of the explainer style ids listed.',
    ),
  characterKey: z
    .string()
    .nullable()
    .describe('The character on screen, or null for explainer shots.'),
  productInShot: z
    .boolean()
    .describe('True when the physical product should be visible in this shot.'),
  productHero: z
    .boolean()
    .describe(
      'True only when the PRODUCT ITSELF is the subject of the shot — a pack shot, a hero ' +
        'shot, the end card — with no person in frame. These shots are built from the real ' +
        'product photograph instead of being generated, so the packaging and its text are ' +
        'exactly right. Requires productInShot true and characterKey null. Usually one shot, ' +
        'at or near the CTA.',
    ),
  framePrompt: z
    .string()
    .describe(
      'Prompt for the STILL starter frame. Describe subject, composition, framing and action ' +
        'only — never the art style, which is appended automatically from the style preset. ' +
        'One or two sentences.',
    ),
  animationPrompt: z
    .string()
    .describe(
      'Prompt for animating that still. Describe only what MOVES and how the camera behaves, ' +
        'in one sentence. Keep motion small: a single subject action plus one camera move. ' +
        'Do not restate the scene.',
    ),
  needsEndFrame: z
    .boolean()
    .describe(
      'True only when this shot needs a specific ending composition (a reveal, a transformation, ' +
        'a match cut into the next shot). Costs an extra frame, so use it sparingly — expect ' +
        'roughly one segment in ten.',
    ),
});

export const ScenePlan = z.object({
  visualBrief: z
    .string()
    .describe(
      'Three to five sentences establishing the world of the ad: setting, palette, tone, and ' +
        'the through-line that makes the shots feel like one piece.',
    ),
  characters: z.array(PlannedCharacter),
  segments: z.array(PlannedSegmentFields),
});

export type ScenePlan = z.infer<typeof ScenePlan>;
export type PlannedCharacter = z.infer<typeof PlannedCharacter>;
export type PlannedSegmentFields = z.infer<typeof PlannedSegmentFields>;
