import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { adminRemoveDevice } from '@/lib/license/admin';
import { forwardAdmin, licensesAvailable, remoteAdmin } from '@/lib/license/remote';

/**
 * DELETE — "Remove computer": frees its seat on the key and refuses that
 * computer from its next renewal on. Removing an already removed computer
 * deletes it, so it may activate the key again. Owner only.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string; deviceId: string }> }) {
  if (!licensesAvailable()) return NextResponse.json({ error: 'This server does not issue license keys.' }, { status: 404 });
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const { id, deviceId } = await ctx.params;
  return remoteAdmin()
    ? forwardAdmin('DELETE', `/licenses/${encodeURIComponent(id)}/devices/${encodeURIComponent(deviceId)}`)
    : adminRemoveDevice(id, deviceId);
}
