import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { isUuid, notFound } from '@/lib/api/guard';
import { deleteEndpoint, listEndpoints, publicUrl, updateEndpoint, WEBHOOK_EVENTS } from '@/lib/webhooks';

/**
 * One webhook endpoint. Owner only, browser session only.
 *   PATCH { url?, description?, events?, enabled? }   change it
 *   DELETE                                            remove it with its delivery log (retries waiting for it stop)
 */

async function view() {
  return { endpoints: await listEndpoints(), events: WEBHOOK_EVENTS, publicUrl: publicUrl() };
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  if (!isUuid(id)) return notFound('No such webhook.');
  const body = await req.json().catch(() => ({}));
  try {
    if (!(await updateEndpoint(id, { url: body?.url, description: body?.description, events: body?.events, enabled: body?.enabled }))) return notFound('No such webhook.');
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  return NextResponse.json(await view());
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  if (!isUuid(id) || !(await deleteEndpoint(id))) return notFound('No such webhook.');
  return NextResponse.json({ ok: true, ...(await view()) });
}
