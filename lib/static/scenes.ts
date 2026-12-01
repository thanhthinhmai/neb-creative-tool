import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { staticAds } from '../db/schema';
import { imageProviderFor } from '../providers';
import { imageBlock, isMock, structured } from '../social/analyze';
import { save } from '../storage';

/**
 * A scene photo for a static ad: the product, as its real photo shows it, put
 * in a new setting by an image model — for products whose own photos are
 * few, plain or all on white. The new photo joins the product's photos (any
 * slot can use it) and is checked against the real one: the model must not
 * change the product, add text or a logo.
 */

const Check = z.object({
  ok: z.boolean().describe('true when the product is the same product and nothing below is wrong.'),
  issues: z.array(z.string()).describe('Each problem in one sentence; empty when ok.'),
});

const CHECK_SYSTEM = `
You compare a generated product photo with the product's REAL photo. The new
photo puts the same product in a new setting. It is wrong when:
- the product changed: shape, proportions, colours, materials, parts added or
  missing, printed text or markings changed or misspelled;
- text, a logo, a watermark or a brand mark was added anywhere;
- the product is cut off, melted, duplicated or physically impossible;
- it looks like an illustration rather than a photograph.
The setting itself (room, light, props) is free to differ. Be specific.
`.trim();

export async function checkScene(realUrl: string, sceneUrl: string, facts: string): Promise<{ ok: boolean; issues: string[] }> {
  if (isMock()) return { ok: true, issues: [] };
  return structured<z.infer<typeof Check>>({
    task: 'scene-check',
    system: CHECK_SYSTEM,
    format: Check,
    content: [
      { type: 'text', text: 'REAL PRODUCT PHOTO:' },
      await imageBlock(realUrl),
      { type: 'text', text: 'GENERATED SCENE PHOTO:' },
      await imageBlock(sceneUrl),
      { type: 'text', text: `PRODUCT FACTS:\n${facts || '(none)'}\n\nCheck the generated photo.` },
    ],
  });
}

/** Make one scene photo from the product's photo `from`, add it to the ad's photos, check it. */
export async function makeScene(args: { adId: string; from: number; setting: string; model?: string | null }): Promise<{ url: string; qc: { ok: boolean; issues: string[] } | null }> {
  const [ad] = await db.select().from(staticAds).where(eq(staticAds.id, args.adId));
  if (!ad?.product?.photos.length) throw new Error('This ad has no product photos to start from.');
  const real = ad.product.photos[Math.min(Math.max(0, args.from), ad.product.photos.length - 1)];
  const setting = args.setting.trim() || 'a warm, softly lit lifestyle setting that suits the product';
  const example = ad.product.example?.trim();
  const prompt =
    `A photorealistic product photograph of EXACTLY the product in the reference image, placed in a new setting: ${setting}. ` +
    (example
      ? `It is a personalised product: wherever the reference shows placeholder text (such as "YOUR TEAM", "YOUR NAME", "00"), print this example instead — ${example} — in the same font, colours, size and position as the placeholder it replaces. `
      : '') +
    'Keep the product identical to the reference — same shape, proportions, colours, materials, every part, and any printed text or markings exactly as they are. ' +
    'The whole product is in frame and in sharp focus, natural light, real camera look. ' +
    'No added text, captions, logos, watermarks or brand marks anywhere.';
  const result = await imageProviderFor(args.model && args.model !== 'default' ? args.model : null).generate({
    prompt,
    aspectRatio: '4:5',
    referenceUrls: [real],
  });
  let url = result.imageUrl;
  // A provider that answers with a remote link: kept here like every other photo.
  if (/^https?:\/\//.test(url)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`The image came back as a link that would not download (${res.status}).`);
    url = (await save({ data: Buffer.from(await res.arrayBuffer()), ext: 'png', key: `static-scene|${args.adId}|${Date.now()}` })).url;
  }
  if (!url.startsWith('/')) throw new Error('The image model returned no picture.');

  const qc = await checkScene(real, url, example ? `${ad.product.facts}\nEXPECTED: the reference's placeholder text replaced by this example personalisation, same font and placement: ${example}. That change is wanted, not a defect.` : ad.product.facts).catch(() => null);
  const [fresh] = await db.select().from(staticAds).where(eq(staticAds.id, args.adId));
  const product = fresh!.product!;
  await db
    .update(staticAds)
    .set({
      product: {
        ...product,
        photos: [...product.photos, url],
        scenes: [...(product.scenes ?? []), { url, prompt: setting, from: args.from, qc }],
      },
      updatedAt: new Date(),
    })
    .where(eq(staticAds.id, args.adId));
  return { url, qc };
}
