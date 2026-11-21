import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { folders } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange, NOT_YOURS } from '@/lib/library/creator';
import { cleanFolderName, getFolder, nameTaken } from '@/lib/library/folders';

async function load(id: string) {
  const brand = await currentBrand();
  return brand ? getFolder(brand.id, id) : null;
}

/** Rename a folder: { name }. The owner, or whoever made the folder. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const f = await load(id);
  if (!f) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), f.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const name = cleanFolderName(body?.name);
  if (!name) return NextResponse.json({ error: 'Give the folder a name.' }, { status: 400 });
  if (await nameTaken(f.brandId, name, f.id)) return NextResponse.json({ error: `There is already a folder called "${name}".` }, { status: 409 });
  await db.update(folders).set({ name }).where(eq(folders.id, f.id));
  return NextResponse.json({ ok: true, name });
}

/** Delete a folder. Its videos stay in the library, in no folder. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const f = await load(id);
  if (!f) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), f.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  await db.delete(folders).where(eq(folders.id, f.id));
  return NextResponse.json({ ok: true });
}
