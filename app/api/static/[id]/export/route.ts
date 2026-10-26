import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { checkStaticAd } from '@/lib/static/qc';
import { replaceExports } from '@/lib/static/versions';
import { withIdempotency } from '@/lib/api/idempotency';
import { formFile, readUploads } from '@/lib/api/fetchUrl';

const SIZES = ['1:1', '4:5', '9:16', '1.91:1'];
const MAX = 12 * 1024 * 1024;

/**
 * The PNGs the overlay editor drew (one per size, form fields named by size):
 * the same canvas as its preview, so the file is what was seen. The files
 * they replace are kept as a version (lib/static/versions.ts); the review is
 * cleared (it was for the old files); the check reruns when the product is known.
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ad = await staticInBrand(id);
  if (!ad) return notFound('not found');
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: 'bad form' }, { status: 400 });
  // Every file checked before any is saved; a form with none of the sizes changes nothing.
  const files: [string, File][] = [];
  for (const size of SIZES) {
    // A file or an http(s) URL (downloaded with the same 12MB limit).
    const f = await readUploads(() => formFile(form, size, { kind: 'image', accept: ['image/png'], maxBytes: MAX }));
    if (f instanceof Response) return f;
    if (!(f instanceof File) || !f.size) continue;
    if (f.type !== 'image/png' || f.size > MAX) return NextResponse.json({ error: `${size}: not a PNG under 12MB` }, { status: 400 });
    files.push([size, f]);
  }
  if (!files.length) return NextResponse.json({ error: 'Nothing to export.' }, { status: 400 });
  const exports: Record<string, string> = { ...ad.exports };
  for (const [size, f] of files) {
    const saved = await save({ data: Buffer.from(await f.arrayBuffer()), ext: 'png', key: `static-ad|${id}|${size}|${Date.now()}` });
    exports[size] = saved.url;
  }
  await replaceExports(ad, exports, {}, 'before re-exporting');
  const [updated] = await db.select().from(staticAds).where(eq(staticAds.id, id));
  if (updated.product) void checkStaticAd(id).catch(() => {});
  return NextResponse.json({ ad: updated });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
