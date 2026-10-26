import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile, unlink } from 'node:fs/promises';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { isUuid, notFound } from '@/lib/api/guard';
import { formFile, readUploads } from '@/lib/api/fetchUrl';
import { references } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { run as ffmpeg } from '@/lib/render/ffmpeg';
import { REFERENCE_KINDS, MAX_REFS_PER_KIND, type ReferenceKind } from '@/lib/domain/types';

/**
 * Reference images: the product, a character, a look to match.
 *
 * Stored on our disk like generated media, and handed to the image model as a
 * base64 data URI at generation time (see storage.readAsDataUri) — fal cannot
 * fetch a localhost URL, and this avoids needing a public bucket at all.
 *
 * Every upload is re-encoded down to MAX_EDGE before it is stored. These bytes
 * ride inside EVERY frame request of a run, base64 costs a third on top, and a
 * 12MP phone photo would make each request tens of megabytes for no gain in
 * likeness.
 */

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_EDGE = 1280;
const ACCEPTED = new Set(['image/png', 'image/jpeg', 'image/webp']);

export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ references: [] });

  const rows = await db
    .select()
    .from(references)
    .where(eq(references.brandId, brand.id))
    .orderBy(desc(references.createdAt));

  return NextResponse.json({ references: rows });
}

export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) {
    return NextResponse.json({ error: 'No brand configured. Run: npm run seed' }, { status: 400 });
  }

  const form = await req.formData().catch(() => null);
  // A file or an http(s) URL (downloaded with the same 12MB limit).
  const file = await readUploads(() => formFile(form, 'file', { kind: 'image', maxBytes: MAX_UPLOAD_BYTES }));
  if (file instanceof Response) return file;
  const kind = String(form?.get('kind') ?? '');
  const label = String(form?.get('label') ?? '').slice(0, 120);
  const notes = String(form?.get('notes') ?? '').slice(0, 500);

  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'file is required' }, { status: 400 });
  }
  if (!REFERENCE_KINDS.includes(kind as ReferenceKind)) {
    return NextResponse.json(
      { error: `kind must be one of ${REFERENCE_KINDS.join(', ')}` },
      { status: 400 },
    );
  }
  if (!ACCEPTED.has(file.type)) {
    return NextResponse.json(
      { error: `unsupported image type "${file.type}" — use PNG, JPEG or WebP` },
      { status: 400 },
    );
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `image is ${(file.size / 1e6).toFixed(1)}MB, the limit is 12MB` },
      { status: 400 },
    );
  }

  // The cap is per kind, and it is deliberate: three images is enough to pin an
  // identity and more than that starts diluting the prompt.
  const existing = await db
    .select({ id: references.id })
    .from(references)
    .where(and(eq(references.brandId, brand.id), eq(references.kind, kind as ReferenceKind)));
  if (existing.length >= MAX_REFS_PER_KIND) {
    return NextResponse.json(
      { error: `${kind} already has ${MAX_REFS_PER_KIND} images — delete one first` },
      { status: 400 },
    );
  }

  const original = Buffer.from(await file.arrayBuffer());
  const tmpIn = join(tmpdir(), `ref-${randomUUID()}`);
  const tmpOut = join(tmpdir(), `ref-${randomUUID()}.jpg`);
  let stored;
  try {
    await writeFile(tmpIn, original);
    // Long edge to MAX_EDGE, never upscaling a smaller image. -2 keeps the
    // other edge even, which some encoders require.
    //
    // Then flattened onto white. JPEG has no alpha, and a cut-out product PNG
    // — the most common kind of pack shot there is — used to come out on solid
    // BLACK: the image model drew the pack in a void, and the Ken Burns pack
    // shot padded it with black. Opaque images are unchanged by this.
    await ffmpeg([
      '-i',
      tmpIn,
      '-filter_complex',
      `[0:v]scale='if(gt(iw,ih),min(${MAX_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${MAX_EDGE},ih))',` +
        `format=rgba,split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay=format=auto`,
      '-q:v',
      '3',
      tmpOut,
    ]);
    stored = await save({
      data: await readFile(tmpOut),
      ext: 'jpg',
      key: `reference:${brand.id}:${kind}:${original.length}:${file.name}`,
    });
  } catch (err) {
    return NextResponse.json(
      { error: `could not read that image: ${err instanceof Error ? err.message : String(err)}` },
      { status: 400 },
    );
  } finally {
    await unlink(tmpIn).catch(() => {});
    await unlink(tmpOut).catch(() => {});
  }

  const [row] = await db
    .insert(references)
    .values({
      brandId: brand.id,
      kind: kind as ReferenceKind,
      url: stored.url,
      label: label || file.name.replace(/\.[^.]+$/, '').slice(0, 120),
      notes: notes || null,
    })
    .returning();

  return NextResponse.json({ reference: row });
}

/**
 * Edit a reference's notes after upload. For a product they are its facts —
 * the exact label text, colours, logo, what must never change — told to the
 * planner and to the frame and clip checks (lib/social/clipQc.ts adFactsFor),
 * which read them at check time: a fact added now applies to the next check.
 */
export async function PATCH(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'no brand' }, { status: 400 });
  const body = await req.json().catch(() => null);
  const id = String(body?.id ?? '');
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  if (!isUuid(id)) return notFound('not found');
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 2000) || null : undefined;
  const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 120) || null : undefined;
  if (notes === undefined && label === undefined) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
  const [row] = await db
    .update(references)
    .set({ ...(notes !== undefined ? { notes } : {}), ...(label !== undefined ? { label } : {}) })
    .where(and(eq(references.id, id), eq(references.brandId, brand.id)))
    .returning();
  if (!row) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ reference: row });
}

export async function DELETE(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'no brand' }, { status: 400 });

  const id = new URL(req.url).searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  if (!isUuid(id)) return notFound('not found');

  // Scoped to the brand so an id from elsewhere cannot delete someone's work
  // (it answers like a missing one). The file on disk is left alone: it is
  // content-addressed and a finished run may still be pointing at it.
  const gone = await db
    .delete(references)
    .where(and(eq(references.id, id), eq(references.brandId, brand.id)))
    .returning({ id: references.id });
  if (!gone.length) return notFound('not found');
  return NextResponse.json({ ok: true });
}
