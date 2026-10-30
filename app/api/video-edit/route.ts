import { NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { editProjects } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { formFile, readUploads } from '@/lib/api/fetchUrl';
import { withIdempotency } from '@/lib/api/idempotency';
import { createEdit, reapStaleEdits } from '@/lib/videoEdit/project';

/**
 * Edit video: uploaded videos edited by chat.
 *   GET   the brand's edits, newest first
 *   POST  multipart { video: file or http(s) URL, name? } → { id } (202); analysing goes on in the background
 */

const MAX_VIDEO = 300 * 1024 * 1024;
const EXT: Record<string, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv' };

export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ edits: [] });
  await reapStaleEdits(brand.id);
  const rows = await db
    .select({ id: editProjects.id, name: editProjects.name, status: editProjects.status, error: editProjects.error, previewUrl: editProjects.previewUrl, updatedAt: editProjects.updatedAt, createdAt: editProjects.createdAt })
    .from(editProjects)
    .where(eq(editProjects.brandId, brand.id))
    .orderBy(desc(editProjects.updatedAt))
    .limit(60);
  return NextResponse.json({ edits: rows });
}

async function postHandler(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await req.formData().catch(() => null);
  // A body cut short (over next.config's proxyClientMaxBodySize) also lands here.
  if (!form) return NextResponse.json({ error: 'The upload could not be read: send the video as a multipart form, at most 300 MB.' }, { status: 400 });
  const upload = await readUploads(() => formFile(form, 'video', { kind: 'video', maxBytes: MAX_VIDEO }));
  if (upload instanceof Response) return upload;
  if (!upload) return NextResponse.json({ error: 'Add the video (a file, or a link to one).' }, { status: 400 });
  const ext = EXT[upload.type] ?? (/\.(mp4|mov|webm|mkv)$/i.exec(upload.name)?.[1]?.toLowerCase() ?? '');
  if (!ext) return NextResponse.json({ error: `"${upload.name}" is not a video this can read (MP4, MOV, WebM, MKV).` }, { status: 400 });
  const name = String(form.get('name') ?? '').trim() || upload.name.replace(/\.[a-z0-9]+$/i, '') || 'Uploaded video';
  const user = await currentUser().catch(() => null);
  const id = await createEdit({ brandId: brand.id, name: name.slice(0, 120), video: Buffer.from(await upload.arrayBuffer()), ext, createdBy: user?.id ?? null });
  return NextResponse.json({ id }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
