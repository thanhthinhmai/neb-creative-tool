import { z } from 'zod';
import { isMock, structured } from './social/analyze';

/**
 * Does a template suit a new product? A template was made and proven for
 * one kind of product; reused for a very different one (a nightdress try-on
 * for a hockey jersey) its shots, poses and words fight the product — the
 * hockey clone had to be fixed shot by shot. This only warns; the user decides.
 */

const Fit = z.object({
  fit: z.enum(['good', 'stretch', 'poor']).describe('good = same kind of product; stretch = different but the concept carries; poor = the template shows things this product cannot do or be.'),
  note: z.string().describe('One or two sentences: what carries over, and what will need changing or will look wrong.'),
});
export type TemplateFit = z.infer<typeof Fit>;

const SYSTEM = `
You judge whether an ad template made for one product suits another. The
template keeps its shots, poses, props, layout and the job of each line; only
the product and its words change. Say "poor" when the template relies on
something the new product does not have or cannot do (worn vs held, a dress's
length, a pocket, a flat lay of a garment for a rigid object); "stretch" when
the concept carries but some shots or lines will need care; "good" when it is
the same kind of product. Be concrete and short.
`.trim();

export async function checkTemplateFit(args: {
  /** What the template was made for: its product kind, example product, description. */
  template: string;
  productName: string;
  facts?: string | null;
}): Promise<TemplateFit> {
  if (isMock() || !args.template.trim()) return { fit: 'good', note: '' };
  return structured<TemplateFit>({
    task: 'template-fit',
    system: SYSTEM,
    format: Fit,
    content: [
      {
        type: 'text',
        text: `TEMPLATE MADE FOR:\n${args.template}\n\nNEW PRODUCT: ${args.productName}\n${args.facts ? `FACTS:\n${args.facts.slice(0, 2000)}` : ''}\n\nDoes the template suit the new product?`,
      },
    ],
  });
}
