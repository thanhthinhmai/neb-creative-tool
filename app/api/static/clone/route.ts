import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { currentBrand } from '@/lib/db/brand';
import { save } from '@/lib/storage';
import { saveProductPhoto } from '@/lib/social/project';
import { startClone } from '@/lib/static/clone';
import { isLanguage } from '@/lib/static/language';
import { sizeOf } from '@/lib/static/compose';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticReferences } from '@/lib/db/schema';
import { withIdempotency } from '@/lib/api/idempotency';
import { formFile, formFiles, readUploads } from '@/lib/api/fetchUrl';

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MAX = 15 * 1024 * 1024;

/**
 * Clone a static ad. Form: the reference as "referenceLink" (a Meta Ad
 * Library link or an image link) or a "reference" file; the product as
 * "productLink" (its page) or "photos" files with "productName" and "facts".
 * Optional: "language" (en, vi …), "sizes" (comma-separated size ids), "headlines"
 * (newline-separated headline ideas, e.g. from the AI Copywriter).
 * Answers at once with the ad's id; the page follows its status.
 */
async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: 'bad form' }, { status: 400 });

  let referenceLink = String(form.get('referenceLink') ?? '').trim() || null;
  // "reference" and "photos" take files or http(s) URLs (downloaded with the same 15MB limit).
  const uploads = await readUploads(async () => ({
    referenceFile: form.get('referenceId') ? null : await formFile(form, 'reference', { kind: 'image', maxBytes: MAX }),
    files: await formFiles(form, 'photos', { kind: 'image', maxBytes: MAX, take: 10 }),
  }));
  if (uploads instanceof Response) return uploads;
  const { referenceFile } = uploads;
  const referenceId = String(form.get('referenceId') ?? '').trim();
  let referenceUrl: string | null = null;
  let baseSpec: Record<string, unknown> | null = null;
  let templateKind: string | null = null;
  if (referenceId) {
    // From the library: its picture, and its proven design when it has one.
    const [ref] = await db.select().from(staticReferences).where(and(eq(staticReferences.id, referenceId), eq(staticReferences.brandId, brand.id)));
    if (!ref) return NextResponse.json({ error: 'That library reference is gone.' }, { status: 400 });
    referenceUrl = ref.imageUrl;
    referenceLink = ref.link;
    baseSpec = ref.spec;
    templateKind = [ref.productKind && `Product kind: ${ref.productKind}`, `Name: ${ref.name}`, ref.note && `Note: ${ref.note}`].filter(Boolean).join('\n');
    await db.update(staticReferences).set({ uses: sql`${staticReferences.uses} + 1` }).where(eq(staticReferences.id, ref.id));
  } else if (referenceFile instanceof File && referenceFile.size) {
    const ext = TYPES[referenceFile.type];
    if (!ext || referenceFile.size > MAX) return NextResponse.json({ error: 'The reference must be a PNG, JPEG or WebP under 15MB.' }, { status: 400 });
    const data = Buffer.from(await referenceFile.arrayBuffer());
    referenceUrl = (await save({ data, ext, key: `static-reference|${createHash('sha256').update(data).digest('hex')}` })).url;
  } else if (!referenceLink || !/^https?:\/\//.test(referenceLink)) {
    return NextResponse.json({ error: 'Paste the reference ad link, or upload its image.' }, { status: 400 });
  }

  const productLink = String(form.get('productLink') ?? '').trim() || null;
  const { files } = uploads;
  let product: { title: string; facts: string; photos: string[] } | null = null;
  if (files.length) {
    const title = String(form.get('productName') ?? '').trim();
    if (!title) return NextResponse.json({ error: 'Name the product.' }, { status: 400 });
    const photos: string[] = [];
    for (const f of files.slice(0, 10)) {
      if (!TYPES[f.type] || f.size > MAX) return NextResponse.json({ error: `"${f.name}" is not a PNG, JPEG or WebP under 15MB.` }, { status: 400 });
      photos.push(await saveProductPhoto(Buffer.from(await f.arrayBuffer()), f.name));
    }
    product = { title, facts: String(form.get('facts') ?? '').trim(), photos };
  } else if (!productLink || !/^https?:\/\//.test(productLink)) {
    return NextResponse.json({ error: 'Paste the product page link, or upload its photos.' }, { status: 400 });
  }

  const example = String(form.get('example') ?? '').trim().slice(0, 300) || null;
  const language = String(form.get('language') ?? '');
  const sizes = String(form.get('sizes') ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => sizeOf(x));
  const headlineIdeas = String(form.get('headlines') ?? '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 12);
  const id = await startClone({
    brandId: brand.id,
    referenceLink,
    referenceUrl,
    productLink,
    product,
    example,
    baseSpec,
    templateKind,
    language: isLanguage(language) && language !== 'en' ? language : null,
    sizes,
    headlineIdeas,
  });
  return NextResponse.json({ id }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
