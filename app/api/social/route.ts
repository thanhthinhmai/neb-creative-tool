import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { socialProjects } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { getStyle } from '@/lib/domain/styles';
import { getVoice, isNoVoice } from '@/lib/domain/voices';
import { track } from '@/lib/social/background';
import { analyzeProject, saveProductPhoto } from '@/lib/social/project';
import { checkReference, validateVideoLink } from '@/lib/social/download';
import { isMock } from '@/lib/social/analyze';
import { AD_KINDS, type AdKind } from '@/lib/voice/adapt';
import { stampCreator } from '@/lib/library/creator';
import { currentUser } from '@/lib/auth/server';
import { productIdIn } from '@/lib/products/store';
import { formIds } from '@/lib/channels/input';
import { tagVideo } from '@/lib/channels/targets';
import { withIdempotency } from '@/lib/api/idempotency';
import { formFile, formFiles, readUploads, readForm } from '@/lib/api/fetchUrl';

const VIDEO_TYPES: Record<string, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_VIDEO = 200 * 1024 * 1024;
const MAX_PHOTO = 15 * 1024 * 1024;
const MAX_PHOTOS = 10;

export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ projects: [] });
  const rows = await db
    .select()
    .from(socialProjects)
    .where(eq(socialProjects.brandId, brand.id))
    .orderBy(desc(socialProjects.createdAt))
    .limit(30);
  return NextResponse.json({ projects: rows });
}

/**
 * Start a Social clone: store the reference video and the product photos,
 * then analyse in the background (minutes) — the page polls GET /api/social/:id.
 */
async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await readForm(req);
  if (!form) return NextResponse.json({ error: 'bad form' }, { status: 400 });

  // Each file field also takes an http(s) URL, downloaded with the same limits (lib/api/fetchUrl.ts).
  const uploads = await readUploads(async () => ({
    video: await formFile(form, 'video', { kind: 'video', maxBytes: MAX_VIDEO }),
    photos: await formFiles(form, 'photos', { kind: 'image', maxBytes: MAX_PHOTO, max: MAX_PHOTOS }),
  }));
  if (uploads instanceof Response) return uploads;
  const { video, photos } = uploads;
  const link = String(form.get('videoLink') ?? '').trim();
  const productName = String(form.get('productName') ?? '').trim();
  const name = String(form.get('name') ?? '').trim() || `${productName || 'Social'} clone`;
  const brief = String(form.get('brief') ?? '').trim() || null;
  const aspectRatio = String(form.get('aspectRatio') ?? '9:16');
  const styleId = String(form.get('styleId') ?? 'hyper-realism');
  const adKind = String(form.get('adKind') ?? 'social');
  // From the one creator (/create): what the user states about the product, who stands in, the words on screen.
  const productFacts = String(form.get('productFacts') ?? '').trim() || null;
  const talent = String(form.get('talent') ?? '').trim() || null;
  const textMode = String(form.get('textMode') ?? '');
  // The voice picked before the analysis ("none" = no AI voice, the default); left out = the kind's voice once our lines exist.
  const voiceChoice = String(form.get('voiceId') ?? '').trim();
  const voiceId = getVoice(voiceChoice) || isNoVoice(voiceChoice) ? voiceChoice : null;

  // A link (downloaded in the background) or an uploaded file — one of the two.
  const hasFile = video instanceof File && video.size > 0;
  let sourceUrl: string | null = null;
  if (!hasFile) {
    if (!link) return NextResponse.json({ error: 'Paste a link to the reference video, or upload the file.' }, { status: 400 });
    try {
      sourceUrl = validateVideoLink(link);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  const ext = hasFile ? VIDEO_TYPES[(video as File).type] : 'mp4';
  if (hasFile && !ext) {
    return NextResponse.json({ error: `Unsupported video "${(video as File).type}" — use MP4, MOV or WebM.` }, { status: 400 });
  }
  if (hasFile && (video as File).size > MAX_VIDEO) {
    return NextResponse.json({ error: 'The video is over 200MB.' }, { status: 400 });
  }
  if (!productName) return NextResponse.json({ error: 'Name the product.' }, { status: 400 });
  if (!photos.length) return NextResponse.json({ error: 'Add at least one product photo.' }, { status: 400 });
  if (photos.length > MAX_PHOTOS) return NextResponse.json({ error: `At most ${MAX_PHOTOS} photos.` }, { status: 400 });
  for (const p of photos) {
    if (!IMAGE_TYPES.has(p.type)) {
      return NextResponse.json({ error: `"${p.name}" is not PNG, JPEG or WebP.` }, { status: 400 });
    }
    if (p.size > MAX_PHOTO) return NextResponse.json({ error: `"${p.name}" is over 15MB.` }, { status: 400 });
  }
  if (!['9:16', '1:1', '16:9'].includes(aspectRatio)) {
    return NextResponse.json({ error: 'bad aspect ratio' }, { status: 400 });
  }
  if (!getStyle(styleId)) return NextResponse.json({ error: `unknown style "${styleId}"` }, { status: 400 });

  // A video its site will not give is told here, while the link can still be changed.
  if (sourceUrl && !isMock()) {
    try {
      await checkReference(sourceUrl, brand.id);
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 400 });
    }
  }

  let videoUrl = '';
  if (hasFile) {
    const bytes = Buffer.from(await (video as File).arrayBuffer());
    const digest = createHash('sha256').update(bytes).digest('hex');
    videoUrl = (await save({ data: bytes, ext, key: `social-reference|${digest}` })).url;
  }
  const photoUrls: { url: string }[] = [];
  for (const p of photos) photoUrls.push({ url: await saveProductPhoto(Buffer.from(await p.arrayBuffer()), p.name) });

  // Picked in the library (/create?product=<id>): facts corrected later can go back to it.
  const productId = await productIdIn(brand.id, form.get('productId'));
  const [project] = await db
    .insert(socialProjects)
    .values({
      brandId: brand.id,
      name,
      productName,
      brief,
      aspectRatio: aspectRatio as '9:16' | '1:1' | '16:9',
      styleId,
      adKind: AD_KINDS.includes(adKind as AdKind) ? (adKind as AdKind) : 'social',
      productFacts,
      productId,
      talent,
      voiceId,
      // A UGC or VSL reads captions following the voice; a Social clone keeps the reference's on-screen text.
      textMode: ['onscreen', 'captions', 'none'].includes(textMode) ? (textMode as 'onscreen' | 'captions' | 'none') : adKind === 'social' ? 'onscreen' : 'captions',
      referenceVideoUrl: videoUrl,
      sourceUrl,
      durationS: 0,
      photos: photoUrls,
      status: sourceUrl ? 'downloading' : 'analyzing',
    })
    .returning();
  await stampCreator('project', project.id);
  // The channels it is meant for (/create's Channels field): tags on the project, carried to its run.
  const channelIds = formIds(form, 'channelIds');
  if (channelIds.length) await tagVideo(brand.id, { projectId: project.id }, channelIds, (await currentUser())?.id ?? null);

  // Not awaited: the analysis outlives this request and reports through status.
  // Tracked, so a restart in the middle is noticed and the project can be tried again.
  track(project.id, () => analyzeProject(project.id));
  return NextResponse.json({ project }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
