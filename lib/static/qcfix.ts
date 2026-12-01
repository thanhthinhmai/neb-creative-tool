import { z } from 'zod';
import type { staticAds } from '../db/schema';
import { imageBlock, isMock, structured } from '../social/analyze';
import { TEMPLATES, withSpecDefaults, type CompositeSpec } from './compose';
import { withDefaults, type StaticLayout } from '../../components/static/layout';

/**
 * A fix for what the check found, PROPOSED — nothing is saved: the editor
 * shows it beside the current design and the user applies it or not (QC
 * reports; changes are the user's). Only what the issues need is changed.
 */

type Ad = typeof staticAds.$inferSelect;

const SpecFix = z.object({
  template: z.enum(TEMPLATES.map((t) => t.id) as [string, ...string[]]).describe('Keep the current one unless an issue needs another.'),
  slots: z
    .array(z.object({ photo: z.number().int(), x: z.number(), y: z.number(), zoom: z.number(), fit: z.boolean(), fitFill: z.enum(['card', 'blur']) }))
    .describe('Every slot, in order, changed only where an issue asks (crop position, zoom, fit, or another photo).'),
  headline: z.string(),
  subhead: z.string(),
  footLeft: z.string(),
  footLeftSub: z.string(),
  footRight: z.string(),
  changes: z.array(z.string()).describe('Each change made and which issue it answers, one short sentence each.'),
});

const LayoutFix = z.object({
  preset: z.enum(['top', 'card', 'badge', 'callouts']),
  focusY: z.number().describe('0 = keep the top of the picture in the crops, 1 = the bottom.'),
  textScale: z.number().describe('0.7–1.4.'),
  headline: z.string(),
  sub: z.string(),
  badge: z.string(),
  cta: z.string(),
  changes: z.array(z.string()),
});

const SYSTEM = `
You fix a static ad's design so the issues its check found go away, changing
as little as possible. You get the current design as JSON, the check's
issues, every rendered size, and (for a clone) the product photos by index.

- Crops that cut the product or its lettering: move x/y toward the subject,
  lower the zoom, or set fit (the whole photo on a plain card surround) for a
  photo whose subject fills it edge to edge.
- Two detail photos alike, or a detail repeating the hero: give a slot
  another photo that shows something different.
- Words that crowd or do not fit: shorten them, same meaning and still true —
  never add a claim. Words flagged as unsupported claims: rewrite them true
  to the facts, or empty them.
- Keep everything an issue does not mention exactly as it is.
`.trim();

export async function proposeFix(ad: Ad): Promise<{ spec?: CompositeSpec; layout?: StaticLayout; changes: string[] }> {
  const issues = ad.qc?.issues ?? [];
  if (!issues.length) throw new Error('The check found nothing to fix.');
  const content: Parameters<typeof structured>[0]['content'] = [
    { type: 'text', text: `ISSUES FOUND:\n${issues.map((i) => `- [${i.severity}${i.size ? `, ${i.size}` : ''}] ${i.note}`).join('\n')}` },
  ];
  for (const [size, url] of Object.entries(ad.exports ?? {})) content.push({ type: 'text', text: `RENDERED ${size}:` }, await imageBlock(url));
  if (ad.product?.facts) content.push({ type: 'text', text: `PRODUCT FACTS:\n${ad.product.facts}` });

  if (ad.kind === 'composite' && ad.spec) {
    const spec = withSpecDefaults(ad.spec);
    for (const [i, url] of (ad.product?.photos ?? []).entries()) content.push({ type: 'text', text: `Product photo ${i}` }, await imageBlock(url));
    content.push({ type: 'text', text: `CURRENT DESIGN:\n${JSON.stringify({ template: spec.template, slots: spec.slots, words: spec.words })}\n\nPropose the fix.` });
    if (isMock()) return { spec, changes: [] };
    const fix = await structured<z.infer<typeof SpecFix>>({ task: 'static-fix-spec', system: SYSTEM, content, format: SpecFix });
    const count = Math.max(1, ad.product?.photos.length ?? 1);
    const next = withSpecDefaults({
      ...spec,
      template: fix.template as CompositeSpec['template'],
      slots: fix.slots.map((s) => ({
        photo: Math.min(Math.max(0, s.photo), count - 1),
        x: Math.min(100, Math.max(0, s.x)),
        y: Math.min(100, Math.max(0, s.y)),
        zoom: Math.min(2.5, Math.max(1, s.zoom || 1)),
        fit: s.fit,
        fitFill: s.fitFill,
      })),
      words: { ...spec.words, headline: fix.headline, subhead: fix.subhead, footLeft: fix.footLeft, footLeftSub: fix.footLeftSub, footRight: fix.footRight },
    });
    return { spec: next, changes: fix.changes };
  }

  const layout = withDefaults(ad.layout as Partial<StaticLayout>);
  content.push({ type: 'text', text: `PICTURE (under the words):` }, await imageBlock(ad.imageUrl));
  content.push({ type: 'text', text: `CURRENT LAYOUT:\n${JSON.stringify(layout)}\n\nPropose the fix.` });
  if (isMock()) return { layout, changes: [] };
  const fix = await structured<z.infer<typeof LayoutFix>>({ task: 'static-fix-layout', system: SYSTEM, content, format: LayoutFix });
  return {
    layout: {
      ...layout,
      preset: fix.preset,
      focusY: Math.min(1, Math.max(0, fix.focusY)),
      textScale: Math.min(1.4, Math.max(0.7, fix.textScale)),
      headline: fix.headline,
      sub: fix.sub,
      badge: fix.badge,
      cta: fix.cta,
    },
    changes: fix.changes,
  };
}
