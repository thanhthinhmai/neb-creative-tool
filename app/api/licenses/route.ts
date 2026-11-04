import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { adminCreate, adminList } from '@/lib/license/admin';
import { forwardAdmin, licensesAvailable, remoteAdmin } from '@/lib/license/remote';

/**
 * License keys for the desktop app (Settings › Licenses). Owner only. The keys
 * are this install's (LICENSE_SIGNING_KEY) or the license server's
 * (LICENSE_ADMIN_URL + LICENSE_ADMIN_TOKEN, lib/license/remote.ts); 404 with neither.
 *   GET                                               every key with its computers (never the key itself)
 *   POST { label, note?, maxDevices?, expiresAt? }    make one; the answer carries the key, shown once
 */
const off = () => NextResponse.json({ error: 'This server does not issue license keys.' }, { status: 404 });

export async function GET() {
  if (!licensesAvailable()) return off();
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  return remoteAdmin() ? forwardAdmin('GET', '/licenses') : adminList();
}

export async function POST(req: Request) {
  if (!licensesAvailable()) return off();
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  return remoteAdmin() ? forwardAdmin('POST', '/licenses', body) : adminCreate(body, auth.user.id);
}
