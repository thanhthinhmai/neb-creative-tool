import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { createEndpoint, listEndpoints, publicUrl, setPublicUrl, WEBHOOK_EVENTS } from '@/lib/webhooks';

/**
 * API webhooks (Settings › Webhooks, lib/webhooks). Owner only, and only from
 * a signed-in browser: an API token cannot list, make or change webhooks.
 *   GET                                         the endpoints with their last 50 deliveries (never the secret), the events, the public URL
 *   POST  { url, description?, events?, enabled? }  make one; the answer carries its secret, shown once
 *   PATCH { publicUrl }                         the address links in the payloads are built on
 */

async function view() {
  return { endpoints: await listEndpoints(), events: WEBHOOK_EVENTS, publicUrl: publicUrl() };
}

const bad = (err: unknown) =>
  NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: (err as { status?: number })?.status ?? 400 });

export async function GET() {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  return NextResponse.json(await view());
}

export async function POST(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    const { id, secret } = await createEndpoint({ url: body?.url, description: body?.description, events: body?.events, enabled: body?.enabled, createdBy: auth.user.id });
    return NextResponse.json({ id, secret, ...(await view()) });
  } catch (err) {
    return bad(err);
  }
}

export async function PATCH(req: Request) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    setPublicUrl(body?.publicUrl);
  } catch (err) {
    return bad(err);
  }
  return NextResponse.json(await view());
}
