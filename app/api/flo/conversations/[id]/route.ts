import { NextResponse } from 'next/server';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { conversations, chatMessages, documents } from '@/lib/db/schema';

/**
 * One chat of the active brand.
 *   GET     its messages and what it made (documents, images, clips)
 *   PATCH   { title } rename
 *   DELETE  remove it (its documents stay in the library)
 */
async function find(id: string) {
  const brand = await currentBrand();
  if (!brand) return null;
  const [c] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.brandId, brand.id)));
  return c ?? null;
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const conversation = await find(id);
  if (!conversation) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const [messages, artifacts] = await Promise.all([
    db.select().from(chatMessages).where(eq(chatMessages.conversationId, id)).orderBy(asc(chatMessages.createdAt)),
    db
      .select({ id: documents.id, kind: documents.kind, title: documents.title, mediaUrl: documents.mediaUrl, createdAt: documents.createdAt })
      .from(documents)
      .where(eq(documents.conversationId, id))
      .orderBy(asc(documents.createdAt)),
  ]);
  return NextResponse.json({ conversation, messages, artifacts });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await find(id))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const title = String(body?.title ?? '').trim().slice(0, 120);
  if (!title) return NextResponse.json({ error: 'A name is needed.' }, { status: 400 });
  await db.update(conversations).set({ title }).where(eq(conversations.id, id));
  return NextResponse.json({ ok: true, title });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await find(id))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  await db.delete(conversations).where(eq(conversations.id, id));
  return NextResponse.json({ ok: true });
}
