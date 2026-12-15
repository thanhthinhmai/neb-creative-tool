import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { requireUser } from '@/lib/auth/server';
import { getChannel } from '@/lib/channels/store';
import { readBody } from '@/lib/channels/input';
import { setManagers } from '@/lib/channels/access';

/**
 * Set who manages one of our channels: { userIds: [...] } replaces the list (owner only).
 * A member sees in the library the videos tagged to the channels they manage, and on
 * /channels only those of our channels. Unknown user ids are left out.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const c = brand ? await getChannel(brand.id, id) : null;
  if (!c) return NextResponse.json({ error: 'not found' }, { status: 404 });
  if (c.kind !== 'own') return NextResponse.json({ error: 'Only our own channels have managers.' }, { status: 400 });
  const body = await readBody(req);
  if (!Array.isArray(body.userIds)) return NextResponse.json({ error: 'userIds must be a list of user ids.' }, { status: 400 });
  const managers = await setManagers(c.id, body.userIds.map(String));
  return NextResponse.json({ ok: true, managers });
}
