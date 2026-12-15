import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { channels } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange, NOT_YOURS } from '@/lib/library/creator';
import { KINDS, type ChannelKind } from '@/lib/channels/platform';
import { getChannel } from '@/lib/channels/store';
import { cleanName, cleanNote, readBody } from '@/lib/channels/input';

async function load(id: string) {
  const brand = await currentBrand();
  return brand ? getChannel(brand.id, id) : null;
}

/** Rename a channel, change its note, or move it between Our channels and Competitors: { name?, note?, kind? }. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const c = await load(id);
  if (!c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), c.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  const body = await readBody(req);
  const set: Partial<typeof channels.$inferInsert> = {};
  // An empty name goes back to the platform's (filled by the next scan).
  if ('name' in body) set.name = cleanName(body.name);
  if ('note' in body) set.note = cleanNote(body.note);
  if ('kind' in body) {
    if (!KINDS.includes(body.kind as ChannelKind)) return NextResponse.json({ error: 'kind must be "own" or "competitor".' }, { status: 400 });
    set.kind = body.kind as ChannelKind;
  }
  if (!Object.keys(set).length) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
  const [row] = await db.update(channels).set(set).where(eq(channels.id, c.id)).returning();
  return NextResponse.json({ ok: true, channel: { id: row.id, name: row.name, note: row.note, kind: row.kind } });
}

/** Delete a channel with its videos and their numbers. App videos linked to them are not touched. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const c = await load(id);
  if (!c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (!mayChange(await currentUser(), c.createdBy)) return NextResponse.json({ error: NOT_YOURS }, { status: 403 });
  await db.delete(channels).where(eq(channels.id, c.id));
  return NextResponse.json({ ok: true });
}
