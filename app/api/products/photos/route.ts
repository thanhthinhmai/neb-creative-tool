import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { formFiles, readForm, readUploads } from '@/lib/api/fetchUrl';
import { MAX_PHOTOS } from '@/lib/products/store';
import { saveProductPhoto } from '@/lib/social/project';

const MAX_BYTES = 15 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/**
 * POST multipart, `photos`: files (or https links) to keep with a library product → { photos: [address] },
 * to send as `photos` when the product is added or changed. PNG, JPEG or WebP, 15 MB each. Anyone signed in.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const form = await readForm(req);
  if (!form) return NextResponse.json({ error: 'Expected form data.' }, { status: 400 });
  const files = await readUploads(() => formFiles(form, 'photos', { kind: 'image', maxBytes: MAX_BYTES, accept: TYPES }));
  if (files instanceof Response) return files;
  if (!files.length) return NextResponse.json({ error: 'Choose a photo.' }, { status: 400 });
  if (files.length > MAX_PHOTOS) return NextResponse.json({ error: `At most ${MAX_PHOTOS} photos a product.` }, { status: 400 });
  for (const f of files) {
    if (!TYPES.includes(f.type)) return NextResponse.json({ error: `"${f.name}" is not PNG, JPEG or WebP.` }, { status: 400 });
    if (f.size > MAX_BYTES) return NextResponse.json({ error: `"${f.name}" is over 15MB.` }, { status: 400 });
  }
  const photos: string[] = [];
  for (const f of files) {
    try {
      photos.push(await saveProductPhoto(Buffer.from(await f.arrayBuffer()), f.name));
    } catch {
      return NextResponse.json({ error: `"${f.name}" could not be read as a picture.` }, { status: 400 });
    }
  }
  return NextResponse.json({ photos });
}
