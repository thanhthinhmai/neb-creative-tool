import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { documents } from '@/lib/db/schema';

/**
 * One saved document of the active brand.
 *   GET     the full document
 *   PATCH   { title?, body? } edit it (the writer's copy is meant to be rewritten)
 *   DELETE  remove it
 */
async function find(id: string) {
  const brand = await currentBrand();
  if (!brand) return null;
  const [d] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.brandId, brand.id)));
  return d ?? null;
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const doc = await find(id);
  if (!doc) return NextResponse.json({ error: 'not found' }, { status: 404 });
  return NextResponse.json({ document: doc });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await find(id))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const set: { title?: string; body?: string; updatedAt: Date } = { updatedAt: new Date() };
  if (typeof body?.title === 'string' && body.title.trim()) set.title = body.title.trim().slice(0, 200);
  if (typeof body?.body === 'string') set.body = body.body;
  const [doc] = await db.update(documents).set(set).where(eq(documents.id, id)).returning();
  return NextResponse.json({ document: doc });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await find(id))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await db.delete(documents).where(eq(documents.id, id));
  return NextResponse.json({ ok: true });
}
