import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { isUuid, notFound } from '@/lib/api/guard';
import { listEndpoints, publicUrl, sendPing, WEBHOOK_EVENTS } from '@/lib/webhooks';

/** POST: send a signed `ping` event to this endpoint now (even when it is disabled; not retried) and answer how it went. Owner only, browser session only. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner', { browserOnly: true });
  if (auth.error) return auth.error;
  const { id } = await ctx.params;
  if (!isUuid(id)) return notFound('No such webhook.');
  const result = await sendPing(id);
  if (!result) return notFound('No such webhook.');
  return NextResponse.json({ result, endpoints: await listEndpoints(), events: WEBHOOK_EVENTS, publicUrl: publicUrl() });
}
