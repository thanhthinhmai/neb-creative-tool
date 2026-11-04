import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { adminDelete, adminUpdate } from '@/lib/license/admin';
import { forwardAdmin, licensesAvailable, remoteAdmin } from '@/lib/license/remote';

/**
 * One license key. Owner only.
 *   PATCH { label?, note?, maxDevices?, expiresAt?, revoked? }   change it; revoked: true stops its computers at their next renewal (≤ 15 min online)
 *   DELETE                                                        delete it and its computers (they stop the same way)
 */
const off = () => NextResponse.json({ error: 'This server does not issue license keys.' }, { status: 404 });

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!licensesAvailable()) return off();
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  return remoteAdmin() ? forwardAdmin('PATCH', `/licenses/${encodeURIComponent(id)}`, body) : adminUpdate(id, body);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!licensesAvailable()) return off();
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  return remoteAdmin() ? forwardAdmin('DELETE', `/licenses/${encodeURIComponent(id)}`) : adminDelete(id);
}
