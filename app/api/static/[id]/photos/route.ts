import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { saveProductPhoto } from '@/lib/social/project';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { formFiles, readUploads } from '@/lib/api/fetchUrl';

const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX = 15 * 1024 * 1024;

/** More product photos for a cloned ad (form field "photos"), added after the ones it has. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  if (!ad.product) return NextResponse.json({ error: 'This ad has no product to add photos to.' }, { status: 409 });
  const form = await req.formData().catch(() => null);
  // Files or http(s) URLs (downloaded with the same 15MB limit); the first 10 are used.
  const files = await readUploads(() => formFiles(form, 'photos', { kind: 'image', maxBytes: MAX, take: 10 }));
  if (files instanceof Response) return files;
  if (!files.length) return NextResponse.json({ error: 'Add a photo.' }, { status: 400 });
  // Every file checked before any is saved: a bad third photo leaves nothing half-added.
  const bad = files.find((f) => !TYPES.has(f.type) || f.size > MAX);
  if (bad) return NextResponse.json({ error: `"${bad.name}" is not a PNG, JPEG or WebP under 15MB.` }, { status: 400 });
  const photos = [...ad.product.photos];
  for (const f of files) photos.push(await saveProductPhoto(Buffer.from(await f.arrayBuffer()), f.name));
  const [updated] = await db
    .update(staticAds)
    .set({ product: { ...ad.product, photos: photos.slice(0, 20) }, updatedAt: new Date() })
    .where(eq(staticAds.id, id))
    .returning();
  return NextResponse.json({ ad: updated });
}
