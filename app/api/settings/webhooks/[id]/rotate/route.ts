import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { isUuid, notFound } from '@/lib/api/guard';
import { rotateSecret } from '@/lib/webhooks';

/** POST: a new signing secret for this endpoint, returned this once; the old one stops signing at once. Owner only, browser session only. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  if (!isUuid(id)) return notFound('No such webhook.');
  const secret = await rotateSecret(id);
  if (!secret) return notFound('No such webhook.');
  return NextResponse.json({ id, secret });
}
