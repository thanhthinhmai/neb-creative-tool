import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { getStyle } from '../domain/styles';
import { MOTION_RULES } from '../domain/motion';
import { claudeCodeStructured, viaClaudeCode } from '../claudeCode/structured';
import { anthropicClient, claudeModel, refusalFallback } from '../anthropic';


function client(): Anthropic {
  return anthropicClient();
}

export const RewrittenPrompts = z.object({
  framePrompt: z
    .string()
    .describe(
      'Rewritten SUBJECT and COMPOSITION for the still frame. No style words, no medium, ' +
        'no lens or render-engine names — the style is appended automatically afterwards.',
    ),
  animationPrompt: z
    .string()
    .describe(
      'Rewritten MOTION only, one sentence: one subject action, nothing about the camera.',
    ),
  changed: z.string().describe('One short line explaining what was changed and why.'),
});
export type RewrittenPrompts = z.infer<typeof RewrittenPrompts>;

const SYSTEM = `
You repair prompts for a video ad pipeline. The user tells you what is wrong
with a generated clip in plain words; you rewrite the prompts so the next roll
fixes it.

Rules:
- Rewrite the SUBJECT only. Never add style, medium, lens, film stock, render
  engine or artist names — a style fragment is appended after you, and naming
  style here applies it twice and corrupts the look.
- The animation prompt is one sentence: one subject action, nothing about the
  camera. These are 3-8 second clips generated from a still. Most complaints
  about a clip looking wrong are caused by asking for too much motion — when
  in doubt, ask for less. Motion rules, each one a real failure:
${MOTION_RULES}
- Change as little as possible. You are fixing a specific complaint, not
  reimagining the shot.
- If the complaint is about anatomy, hands, faces or extra limbs, the fix is
  usually a tighter or more oblique framing that hides the problem area, plus
  less motion — not an instruction to "draw hands correctly".
`.trim();

export interface RewriteRequest {
  framePrompt: string;
  animationPrompt: string;
  complaint: string;
  styleId?: string | null;
}

/** Deterministic stand-in, selected with PLANNER=mock. */
function mockRewrite(req: RewriteRequest): RewrittenPrompts {
  const base = req.framePrompt.split('.')[0]?.trim() || req.complaint;
  return {
    framePrompt: `${base}, framed tighter to keep the composition simple`,
    animationPrompt: 'A single small movement while the camera holds nearly still',
    changed: `mock: tightened framing and reduced motion in response to "${req.complaint.slice(0, 60)}"`,
  };
}

export async function rewritePrompts(req: RewriteRequest): Promise<RewrittenPrompts> {
  if ((process.env.PLANNER ?? '') === 'mock') return mockRewrite(req);

  const style = req.styleId ? getStyle(req.styleId) : undefined;
  const user = [
    style
      ? `The clip is rendered in the "${style.name}" style, which tolerates ${style.motionTolerance} motion. Do not restate the style.`
      : 'No style preset is applied.',
    '',
    `CURRENT FRAME PROMPT (subject only):\n${req.framePrompt}`,
    '',
    `CURRENT ANIMATION PROMPT:\n${req.animationPrompt || '(none)'}`,
    '',
    `WHAT IS WRONG:\n${req.complaint}`,
  ].join('\n');

  const model = claudeModel();
  if (await viaClaudeCode()) {
    const { parsed } = await claudeCodeStructured({
      model,
      system: SYSTEM,
      content: user,
      format: zodOutputFormat(RewrittenPrompts),
      effort: 'medium',
      task: 'rewrite',
    });
    return parsed;
  }

  const message = await client()
    .beta.messages.stream({
      model,
      max_tokens: 8000,
      ...refusalFallback(model),
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: zodOutputFormat(RewrittenPrompts) },
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral', ttl: '1h' } }],
      messages: [{ role: 'user', content: user }],
    })
    .finalMessage();

  if (message.stop_reason === 'refusal') throw new Error('The prompt rewrite was declined.');
  const out = (message as unknown as { parsed_output?: z.infer<typeof RewrittenPrompts> | null }).parsed_output;
  if (!out) throw new Error('Prompt rewrite returned nothing parseable');
  return out;
}
