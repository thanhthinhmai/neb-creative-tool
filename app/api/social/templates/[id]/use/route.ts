import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { saveProductPhoto } from '@/lib/social/project';
import { startFromTemplate } from '@/lib/social/template';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialTemplates } from '@/lib/db/schema';
import { stampCreator } from '@/lib/library/creator';
import { currentUser } from '@/lib/auth/server';
import { productIdIn } from '@/lib/products/store';
import { formIds } from '@/lib/channels/input';
import { tagVideo } from '@/lib/channels/targets';
import { withIdempotency } from '@/lib/api/idempotency';
import { formFiles, readUploads, readForm } from '@/lib/api/fetchUrl';

/** The creator allows 10 photos; the server took 8 — one rule now. */
const MAX_PHOTOS = 10;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_PHOTO = 15 * 1024 * 1024;

/** How the lettering is made: said, not guessed — the image model got it wrong before. */
const LETTERING: Record<string, string> = {
  stitched: 'All lettering and numbers are stitched tackle-twill appliqué (sewn-on twill with zig-zag stitching along every edge).',
  printed: 'All lettering and numbers are flat heat-pressed graphics (no stitching around them).',
};

/**
 * Make a video from a template: product photos, name, a few attributes.
 * Answers at once with the project; the run is created in the background
 * (GET /api/social/:id → status adapting → created, runId set).
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await readForm(req);
  if (!form) return NextResponse.json({ error: 'bad form' }, { status: 400 });
  const productName = String(form.get('productName') ?? '').trim();
  if (!productName) return NextResponse.json({ error: 'Name the product.' }, { status: 400 });
  // Files or http(s) URLs (downloaded with the same 15MB limit).
  const photos = await readUploads(() => formFiles(form, 'photos', { kind: 'image', maxBytes: MAX_PHOTO, max: MAX_PHOTOS }));
  if (photos instanceof Response) return photos;
  if (!photos.length) return NextResponse.json({ error: 'Add the product photos (front and back at least).' }, { status: 400 });
  if (photos.length > MAX_PHOTOS) return NextResponse.json({ error: `At most ${MAX_PHOTOS} photos.` }, { status: 400 });
  // The template first: photos are not saved for a template that is gone.
  const [exists] = await db
    .select({ id: socialTemplates.id })
    .from(socialTemplates)
    .where(and(eq(socialTemplates.id, id), eq(socialTemplates.brandId, brand.id)));
  if (!exists) return NextResponse.json({ error: 'This template no longer exists.' }, { status: 404 });
  for (const p of photos) {
    if (!IMAGE_TYPES.has(p.type)) return NextResponse.json({ error: `"${p.name}" is not PNG, JPEG or WebP.` }, { status: 400 });
    if (p.size > MAX_PHOTO) return NextResponse.json({ error: `"${p.name}" is over 15MB.` }, { status: 400 });
  }
  const lettering = LETTERING[String(form.get('lettering') ?? '')] ?? null;
  const notes = String(form.get('notes') ?? '').trim() || null;
  const pick = (k: string) => {
    const v = String(form.get(k) ?? '').trim();
    return v && v !== 'default' ? v : null;
  };

  const saved: { url: string }[] = [];
  for (const p of photos) saved.push({ url: await saveProductPhoto(Buffer.from(await p.arrayBuffer()), p.name) });
  try {
    const { projectId } = await startFromTemplate({
      templateId: id,
      brandId: brand.id,
      name: String(form.get('name') ?? '').trim() || `${productName} · template`,
      productName,
      brief: notes,
      attributes: lettering,
      photos: saved,
      imageProvider: pick('imageProvider'),
      videoProvider: pick('videoProvider'),
      adKind: (['social', 'ugc', 'vsl'] as const).find((k) => k === pick('adKind')),
      voiceId: pick('voiceId'),
      textMode: (['onscreen', 'captions', 'none'] as const).find((k) => k === pick('textMode')),
      talent: pick('talent'),
      productFacts: pick('productFacts'),
      productId: await productIdIn(brand.id, form.get('productId')),
    });
    await stampCreator('project', projectId);
    // The channels it is meant for (/create's Channels field): tags on the project, carried to its run.
    const channelIds = formIds(form, 'channelIds');
    if (channelIds.length) await tagVideo(brand.id, { projectId }, channelIds, (await currentUser())?.id ?? null);
    return NextResponse.json({ projectId }, { status: 202 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
