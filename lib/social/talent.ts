import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { imageBlock, isMock, qcModel, structured } from './analyze';

/**
 * Who stands in for the reference's person (the "talent" portrait,
 * lib/queue/identity.ts). Never the creator's own face — but the same kind of
 * person: a fixed "woman in her late twenties" put a smiling, airbrushed East
 * Asian woman in place of a young man in black sunglasses (Texas A&M clone,
 * 2026-11-22), which the user saw at once as wrong and as AI.
 */
export const DEFAULT_TALENT =
  'A person with a natural everyday look, no visible tattoos, hair and features of their own — a new person, not modelled on anyone real';

/** Said of every talent portrait and every frame that puts them in: what keeps them from looking generated. */
export const REAL_PHOTO =
  'A real photograph of a real person: natural skin texture with pores and small imperfections, no smoothing, no beauty filter, ' +
  'no doll-like or idealised face, natural unposed expression.';

const TalentModel = z.object({
  description: z
    .string()
    .describe(
      'One or two sentences describing a NEW person of the same kind: gender, age range, skin tone, build, hairstyle and hair colour, ' +
        'accessories worn on the head/face (sunglasses, glasses, cap, beanie, earrings) and the attitude/expression. No clothing. No names.',
    ),
});

const SYSTEM = `These frames come from a reference video. We remake it with our own model in place of the person shown, who must not be copied (no look-alike of their face).

Describe the person we should cast instead: the same gender, the same age range, a similar skin tone, build, hairstyle and hair colour, the same accessories on the head and face (sunglasses, glasses, cap, jewellery), the same attitude and expression (e.g. serious and cool, not smiling). Only what is visible; if several people appear, describe the main one. Do not describe clothing — they will wear our product.`;

/**
 * The talent description for a run: the user's own words when given, else one
 * read from the reference frames that show the person, else DEFAULT_TALENT.
 * Never throws.
 */
export async function talentFor(userTalent: string | null | undefined, personFrames: string[]): Promise<string> {
  const own = userTalent?.trim();
  if (own) return own;
  if (!personFrames.length || isMock()) return DEFAULT_TALENT;
  try {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [{ type: 'text', text: 'Frames of the reference video showing the person:' }];
    for (const url of personFrames.slice(0, 3)) content.push(await imageBlock(url));
    const out = await structured<z.infer<typeof TalentModel>>({ task: 'talent', system: SYSTEM, content, format: TalentModel, model: qcModel() });
    const d = out.description.trim().replace(/\.$/, '');
    return d ? `${d} — a new person, not modelled on anyone real` : DEFAULT_TALENT;
  } catch (err) {
    console.warn('[talent] could not describe the reference person:', err instanceof Error ? err.message : err);
    return DEFAULT_TALENT;
  }
}
