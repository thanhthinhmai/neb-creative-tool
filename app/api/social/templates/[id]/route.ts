import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { socialTemplates } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange, NOT_YOURS } from '@/lib/library/creator';

/** The template, when it is this brand's and the user may change it; else the error answer. */
async function own(id: string, brandId: string) {
  const [t] = await db
    .select({ createdBy: socialTemplates.createdBy })
    .from(socialTemplates)
    .where(and(eq(socialTemplates.id, id), eq(socialTemplates.brandId, brandId)));
  if (!t) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), t.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  return null;
}

/** Rename a template: { name }. Clones already made from it keep their own names. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const denied = await own(id, brand.id);
  if (denied) return denied;
  const body = await req.json().catch(() => null);
  const patch: Partial<typeof socialTemplates.$inferInsert> = {};
  if (typeof body?.name === 'string') {
    const name = body.name.trim().slice(0, 120);
    if (!name) return NextResponse.json({ error: 'The name cannot be empty.' }, { status: 400 });
    patch.name = name;
  }
  for (const k of ['description', 'productKind', 'qcNotes'] as const) {
    if (typeof body?.[k] === 'string') patch[k] = body[k].trim().slice(0, 4000) || null;
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
  const [row] = await db
    .update(socialTemplates)
    .set(patch)
    .where(and(eq(socialTemplates.id, id), eq(socialTemplates.brandId, brand.id)))
    .returning({ id: socialTemplates.id, name: socialTemplates.name });
  if (!row) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ template: row });
}

/** Delete a template (the owner, or who saved it). Projects and runs made from it are kept. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const denied = await own(id, brand.id);
  if (denied) return denied;
  await db.delete(socialTemplates).where(and(eq(socialTemplates.id, id), eq(socialTemplates.brandId, brand.id)));
  return NextResponse.json({ ok: true });
}
