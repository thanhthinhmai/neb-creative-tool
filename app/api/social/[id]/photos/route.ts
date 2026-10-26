import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialProjects } from '@/lib/db/schema';
import { replanProject, saveProductPhoto } from '@/lib/social/project';
import { track } from '@/lib/social/background';
import type { SocialPhoto } from '@/lib/social/schema';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';
import { formFiles, readUploads } from '@/lib/api/fetchUrl';

// The same limits as the other photo uploads (app/api/social/route.ts, batches, templates/[id]/use).
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_PHOTO = 15 * 1024 * 1024;
const MAX_PHOTOS = 10;

/** Add the photos the coverage check asked for, then re-plan (background). */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await socialInBrand(id);
  if (!project) return notFound('not found');
  if (project.runId) return NextResponse.json({ error: 'Already created.' }, { status: 409 });
  if (!project.analysis) return NextResponse.json({ error: 'Wait for the analysis to finish.' }, { status: 409 });
  const form = await req.formData().catch(() => null);
  // Files or http(s) URLs (downloaded with the same limits).
  const files = await readUploads(() => formFiles(form, 'photos', { kind: 'image', maxBytes: MAX_PHOTO, max: MAX_PHOTOS }));
  if (files instanceof Response) return files;
  if (!files.length) return NextResponse.json({ error: 'No photos.' }, { status: 400 });
  const photos = [...(project.photos as SocialPhoto[])];
  if (photos.length + files.length > MAX_PHOTOS) return NextResponse.json({ error: `At most ${MAX_PHOTOS} photos.` }, { status: 400 });
  // Every file checked before any is saved.
  for (const f of files) {
    if (!IMAGE_TYPES.has(f.type)) return NextResponse.json({ error: `"${f.name}" is not PNG, JPEG or WebP.` }, { status: 400 });
    if (f.size > MAX_PHOTO) return NextResponse.json({ error: `"${f.name}" is over 15MB.` }, { status: 400 });
  }
  for (const f of files) photos.push({ url: await saveProductPhoto(Buffer.from(await f.arrayBuffer()), f.name) });
  await db
    .update(socialProjects)
    .set({ photos, status: 'planning', updatedAt: new Date() })
    .where(eq(socialProjects.id, id));
  track(id, () => replanProject(id));
  return NextResponse.json({ ok: true }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
