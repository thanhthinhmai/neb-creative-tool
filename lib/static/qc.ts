import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { staticAds } from '../db/schema';
import { imageBlock, isMock, qcModel, structured } from '../social/analyze';
import { languageName } from './language';

/**
 * The check of a static ad as rendered — the files that will run, every size
 * — against the reference it copies and what is true of the product. It only
 * reports; nothing is changed or re-rendered without the user.
 *
 * When the check itself cannot run (Claude signed out, rate limited …) that is
 * stored too (verdict "error"), so the page stops waiting for it and offers
 * "Check again".
 */

const Report = z.object({
  verdict: z.enum(['pass', 'warn', 'fail']),
  issues: z.array(
    z.object({
      severity: z.enum(['severe', 'minor']),
      size: z.string().describe('The size it is in ("1:1", "4:5", "9:16", "1.91:1", …), or "all".'),
      note: z.string().describe('What is wrong and where, in one sentence, and the fix.'),
    }),
  ),
});
type ReportT = z.infer<typeof Report>;

const SYSTEM = `
You check a static image ad before it runs. You see each rendered size, the
reference ad it copies, the product's photos and its facts.

Severe (verdict fail):
- Words cut off, running off the card, overlapping each other or unreadable.
- A claim not supported by the facts: a price, discount, launch ("new",
  "just released"), award, rating, review, quantity or feature the facts do
  not state. A quote that is not in the facts word for word.
- Anything of the reference's brand left: its name, logo, website, product
  name or people.
- A photo that does not show this product, or shows the wrong thing for its
  slot (a detail slot repeating the hero).
Minor (verdict warn):
- Crowded or cramped words, weak contrast, a crop that cuts the product's
  key part, two detail photos that look alike, a size that reads much worse
  than the others.
- In a 9:16 (story) size: a headline, button or key words inside the top 14%
  or the bottom 20% of the picture, where the Reels/Stories buttons cover them.
- Words in another language than the ad's language.

Do NOT flag: the reference's layout, type or colours being copied (that is
the point); the product's photos being real photos; a photo shown whole on a
plain or blurred surround inside its slot (the "fit" setting — deliberate,
not a letterbox) unless it looks broken. Pass when nothing above
applies. Be specific: say the size and the element.
`.trim();

export async function checkStaticAd(adId: string): Promise<ReportT | null> {
  const [ad] = await db.select().from(staticAds).where(eq(staticAds.id, adId));
  if (!ad?.product || !Object.keys(ad.exports ?? {}).length) return null;
  let report: ReportT;
  if (isMock()) report = { verdict: 'pass', issues: [] };
  else {
    const content: Parameters<typeof structured>[0]['content'] = [];
    for (const [size, url] of Object.entries(ad.exports)) content.push({ type: 'text', text: `RENDERED ${size}:` }, await imageBlock(url));
    if (ad.referenceUrl) content.push({ type: 'text', text: 'REFERENCE AD (copied concept):' }, await imageBlock(ad.referenceUrl));
    for (const [i, url] of ad.product.photos.slice(0, 4).entries()) content.push({ type: 'text', text: `Product photo ${i}:` }, await imageBlock(url));
    content.push({
      type: 'text',
      text: `PRODUCT: ${ad.product.title}\nFACTS:\n${ad.product.facts || '(none given)'}\nTHE AD'S LANGUAGE: ${languageName(ad.language)}\n\nCheck the rendered ad.`,
    });
    try {
      report = await structured<ReportT>({ task: 'static-qc', system: SYSTEM, content, format: Report, model: qcModel() });
    } catch (err) {
      await noteCheckFailed(adId, err);
      throw err;
    }
  }
  await db
    .update(staticAds)
    .set({ qc: { ...report, checkedAt: new Date().toISOString() } })
    .where(eq(staticAds.id, adId));
  return report;
}

/** The check could not run: stored, so the page stops waiting and can offer to check again. */
export async function noteCheckFailed(adId: string, err: unknown): Promise<void> {
  const error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  await db
    .update(staticAds)
    .set({ qc: { verdict: 'error', issues: [], checkedAt: new Date().toISOString(), error } })
    .where(eq(staticAds.id, adId))
    .catch(() => {});
}
