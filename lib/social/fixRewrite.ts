import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { imageBlock, structured } from './analyze';
import { CAMERA_LINE_RULE } from './motionText';

/**
 * The auto-fix's rewrite: new words for a copied shot's picture or motion,
 * written from what its check found, for when the same fault keeps coming
 * back. Learned from the QC arena (2026-11-14): the app redrew the Rays
 * shot 2 end frame with the same words four times, sleeveless every time;
 * the social-qc skill and the QC agent each rewrote that text once, stating
 * the sleeves, piping and "not a vest", and both fixed it on the first try.
 *
 * The text is a whole instruction ("Image 1 is a real photograph…"): it is
 * kept, framing and all, and only what the findings say is wrong is stated
 * plainly — what the picture must show instead, and what it must not show.
 */

const Rewritten = z.object({
  text: z.string().describe('The complete new text, ready to send to the model as is.'),
  changed: z.string().describe('One short line: what was added or changed, and why.'),
});
type Rewritten = z.infer<typeof Rewritten>;

const FRAME_SYSTEM = `You fix the instruction an image model was given to redraw one frame of a reference video with our product in place of the reference's.
The model keeps making the same mistake with the current words. You get the instruction, what the check found wrong in the frame it drew (and the pictures: the reference frame, the frame drawn, our product photos), and the facts about the product.

Write the instruction again:
- Keep it whole: what each image is, the framing to copy, the light, the set, the hands — everything that is not part of the mistake stays word for word.
- State the fix plainly where the product is described: what the frame must show (shape, parts, details, which side, the person) and, in one short clause, the reference's thing it must NOT copy (e.g. "short set-in sleeves with navy piping at the cuffs — NOT the reference vest's sleeveless armholes").
- A mistake that comes from the reference image (the vest's shape, its pockets, its team's marks) needs that said explicitly: the model copies image 1 unless told what to change.
- Never invent product details the facts and photos do not show. No style or lens words.`;

const MOTION_SYSTEM = `You fix the motion text a video model was given for one shot of a clone of a reference video.
The model keeps making the same mistake with the current words. You get the motion text, what the check found wrong in the clip (with measured numbers against the reference), 12 moments of the reference shot and of our clip when they are available, and the motion texts already tried on this shot with what came back.

Write the motion text again:
- Look at the two strips first: describe what the reference actually does over time, and where our clip departs from it.
- Keep what is right; change only what the findings say is wrong.
- Texts already tried failed: do not send one of them again with a few words moved. Change the approach — say the thing the earlier texts left implicit, cut the clause that kept causing the extra movement, or describe the motion more simply.
- Say plainly the one movement the reference makes (direction, how much, when it starts and stops) and what must not happen (no second turn, no swaying, no hands added, the product stays the same) in short clauses.
- The clip starts from OUR START FRAME, already drawn: what it shows is in place. Never ask for that thing to come in, be brought or appear, and never ask for a change our frame already has.
- Under THIS SHOT MUST is what the plan agreed: the new text still makes every item happen, all the way to its end ("the lights come up fully and stay on").
- Never ask for more than the reference does; when in doubt, less. No camera words that the reference does not have.
- ${CAMERA_LINE_RULE}`;

export async function rewriteFrameText(args: {
  text: string;
  /** What the check found in this frame (start or end). */
  findings: string[];
  facts?: string | null;
  referenceUrl?: string | null;
  drawnUrl?: string | null;
  photos?: string[];
}): Promise<Rewritten> {
  // Each picture labelled, so a missing one does not shift the others.
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  const add = async (label: string, url: string | null | undefined) => {
    if (!url) return;
    const block = await imageBlock(url).catch(() => null);
    if (!block) return;
    content.push({ type: 'text', text: label }, block);
  };
  await add('The reference frame (image 1 of the instruction):', args.referenceUrl);
  await add('The frame the model drew (with the mistake):', args.drawnUrl);
  for (const [k, url] of (args.photos ?? []).slice(0, 2).entries()) await add(`Our product photo ${k + 1}:`, url);
  content.push({
    type: 'text',
    text: [
      args.facts ? `PRODUCT FACTS (confirmed by the owner):\n${args.facts}` : '',
      `WHAT IS WRONG IN THE FRAME DRAWN (it came back the same after redrawing):\n${args.findings.map((x) => `- ${x}`).join('\n')}`,
      `CURRENT INSTRUCTION:\n${args.text}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  return structured<Rewritten>({ task: 'fix-frame', system: FRAME_SYSTEM, content, format: Rewritten });
}

/** A motion text tried earlier on this shot and what its clip came back with. */
export interface TriedMotion {
  text: string;
  outcome: string;
}

export async function rewriteMotionText(args: {
  text: string;
  findings: string[];
  measured?: string | null;
  /** The reference shot and our clip, 12 moments each (clipStrips in clipQc.ts). */
  pictures?: Anthropic.Beta.BetaContentBlockParam[];
  /** Earlier texts on this shot, newest first. */
  tried?: TriedMotion[];
  /** The frame the clip starts from, and what the plan says the shot must do. */
  startFrameUrl?: string | null;
  must?: string[];
}): Promise<Rewritten> {
  const tried = (args.tried ?? []).filter((t) => t.text.trim() && t.text.trim() !== args.text.trim()).slice(0, 4);
  const start = args.startFrameUrl ? await imageBlock(args.startFrameUrl).catch(() => null) : null;
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    ...(start ? [{ type: 'text' as const, text: 'OUR START FRAME:' }, start] : []),
    ...(args.pictures ?? []),
    {
      type: 'text',
      text: [
        `WHAT IS WRONG IN THE CLIP (it came back after regenerating):\n${args.findings.map((f) => `- ${f}`).join('\n')}`,
        args.must?.length ? `THIS SHOT MUST:\n${args.must.map((m) => `- ${m}`).join('\n')}` : '',
        args.measured ? `MEASURED AGAINST THE REFERENCE:\n${args.measured}` : '',
        tried.length ? `TEXTS ALREADY TRIED ON THIS SHOT (newest first) — each failed:\n${tried.map((t, k) => `${k + 1}. "${t.text}"\n   came back: ${t.outcome}`).join('\n')}` : '',
        `CURRENT MOTION TEXT (also failed, see above):\n${args.text}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];
  return structured<Rewritten>({ task: 'fix-motion', system: MOTION_SYSTEM, content, format: Rewritten });
}
