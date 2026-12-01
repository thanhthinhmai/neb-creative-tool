import { z } from 'zod';
import { isMock, structured } from '../social/analyze';
import { wordCount, type VoiceLine } from './lines';

/** Which kind of ad the reference is turned into: it sets the voice's register. */
export type AdKind = 'social' | 'ugc' | 'vsl';
export const AD_KINDS: AdKind[] = ['social', 'ugc', 'vsl'];

const Rewritten = z.object({
  lines: z.array(z.object({ index: z.number().int(), text: z.string() })),
});

const SYSTEM = `
You rewrite the voiceover of a proven video ad for a different product. The
video is remade shot for shot with the new product, and each spoken line is
read by an AI voice at the same moment the reference says it — so each new
line must fit the same time.

For every reference line, write the new product's line:
- The SAME JOB in the ad as the reference line: a hook stays a hook, a feature
  stays a feature, the call to action stays a call to action. Keep the
  reference's structure and rhythm (a list of three stays a list of three;
  "which if you know me…" can stay), but every claim is about OUR product.
- About the SAME LENGTH: aim for the word budget given with each line (never
  more than 15% over). A longer line is read faster and sounds rushed.
- Only what is TRUE of our product: use the product facts and brief; never
  invent a feature, a material, a price, a discount or a result. If the
  reference praises something our product does not have (pockets, a
  fragrance, a fabric), say something true instead — never carry it over.
- Never the reference's brand, product name, people or claims.
- Spoken words only: no emoji, hashtags, symbols or stage directions; write
  numbers as they are said ("seventeen" or "17" both read fine; "#17" does not).
- Register for the ad kind:
    social / ugc: a real person talking to camera, first person, casual,
      contractions, like the reference creator.
    vsl: a persuasive voiceover; first person if the reference is first person.
- The new lines must read as ONE continuous script from first to last.
- Where the shot's on-screen text is given, the line may echo it but need not.

Return one entry per reference line, same indexes.
`.trim();

/** The reference's lines rewritten for our product, each within the reference line's time. */
export async function adaptVoiceLines(args: {
  lines: VoiceLine[];
  productName: string;
  brief?: string | null;
  facts?: string | null;
  kind: AdKind;
  /** On-screen text per shot, with its time, to keep the voice and the text on the same subject. */
  overlays?: { start: number; end: number; text: string }[];
}): Promise<VoiceLine[]> {
  if (!args.lines.length) return [];
  if (isMock()) return args.lines.map((l) => ({ ...l, text: l.ref.replace(/\b\w+\b/, args.productName) }));
  const reference = args.lines.map((l, index) => ({
    index,
    from: l.start,
    to: l.end,
    seconds: +(l.end - l.start).toFixed(2),
    wordBudget: wordCount(l.ref),
    reference: l.ref,
    onScreen: (args.overlays ?? []).filter((o) => o.text.trim() && o.start < l.end && o.end > l.start).map((o) => o.text).join(' / ') || undefined,
  }));
  const out = await structured<z.infer<typeof Rewritten>>({
    task: 'voice-adapt',
    system: SYSTEM,
    format: Rewritten,
    content: [
      {
        type: 'text',
        text:
          `AD KIND: ${args.kind}\nOUR PRODUCT: ${args.productName}\n` +
          (args.facts ? `PRODUCT FACTS (true, use these):\n${args.facts}\n` : '') +
          (args.brief ? `BRIEF:\n${args.brief}\n` : '') +
          `\nREFERENCE LINES:\n${JSON.stringify(reference, null, 1)}`,
      },
    ],
  });
  return args.lines.map((l, i) => ({ ...l, text: out.lines.find((x) => x.index === i)?.text.trim() ?? '' }));
}
