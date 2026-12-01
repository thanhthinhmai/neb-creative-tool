import { z } from 'zod';
import { writeIn } from './language';
import { imageBlock, isMock, structured } from '../social/analyze';

/**
 * Words for a static ad, from its picture and what is true of the product:
 * a few headline options, a line under it, a badge and a button. Only facts
 * given here may be claimed — no invented discount, review or result.
 */
export const CopyOptions = z.object({
  headlines: z.array(z.string()).describe('5 headline options, each at most 7 words, different angles (identity, feature, feeling, gift, urgency without fake deadlines).'),
  sub: z.string().describe('One supporting line, at most 12 words.'),
  badge: z.string().describe('A 1–3 word badge that is TRUE (e.g. "Custom name", "Made to order"); empty if nothing true fits.'),
  cta: z.string().describe('A 2–3 word button label.'),
  bullets: z.array(z.string()).describe('4 short feature callouts (at most 5 words each), each a stated product fact.'),
});
export type CopyOptionsT = z.infer<typeof CopyOptions>;

const SYSTEM = `
You write the words of a static image ad for Meta (feed and stories). You see
the picture the words go on, and the product's facts. Write short, concrete,
scroll-stopping words a real brand would run.

- Only claims the facts support. Never invent a price, discount, deadline,
  review, rating, award or result. No competitor names.
- Plain words, no emoji, no hashtags. Write each as it should appear.
- The picture already shows the product: the words say why to want it.
`.trim();

export async function suggestCopy(args: { imageUrl: string; productName: string; facts?: string | null; brief?: string | null; language?: string | null }): Promise<CopyOptionsT> {
  if (isMock()) {
    return { headlines: [`Meet ${args.productName}`], sub: '', badge: '', cta: 'Shop now', bullets: [] };
  }
  return structured<CopyOptionsT>({
    task: 'copy',
    system: SYSTEM + writeIn(args.language),
    format: CopyOptions,
    content: [
      await imageBlock(args.imageUrl),
      {
        type: 'text',
        text:
          `PRODUCT: ${args.productName}\n` +
          (args.facts ? `FACTS (true, use only these):\n${args.facts}\n` : '') +
          (args.brief ? `BRIEF:\n${args.brief}\n` : '') +
          'Write the ad words for this picture.',
      },
    ],
  });
}
