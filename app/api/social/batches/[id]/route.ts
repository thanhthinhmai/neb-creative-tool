import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { videoBatches } from '@/lib/db/schema';
import { batchView, resumeBatch, stopBatch } from '@/lib/social/batch';
import { batchInBrand, notFound, requestViewer } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * One batch: each product, its project and run (status, frames to review).
 *
 * A member opens only the batches they started or that hold a video they may
 * see (lib/channels/access.ts batchVisible; any other answers 404), and sees in
 * it only those products (hiddenItems counts the rest). Stop / Resume: the one
 * who started it and the owner (mayControl); anyone else gets 403.
 *
 *   GET                           the batch, read only. One left "running" by a restart
 *                                 shows status 'running' with running: false — it is not
 *                                 carried on until someone presses Resume (that starts paid work).
 *   POST { action: 'stop' }       no further product is started; runs already made stay
 *   POST { action: 'resume' }     carry on with the products not started yet (also an interrupted one)
 */

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await batchInBrand(id))) return notFound('not found');
  return NextResponse.json({ batch: await batchView(id, await requestViewer()) });
}

async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const row = await batchInBrand(id);
  if (!row) return notFound('not found');
  const viewer = await requestViewer();
  if (viewer && viewer.role !== 'owner' && row.createdBy !== viewer.id)
    return NextResponse.json({ error: 'Only the person who started this batch (or the owner) can stop or resume it.' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  if (body?.action === 'stop') await stopBatch(id);
  else if (body?.action === 'resume') {
    await db.update(videoBatches).set({ status: 'running', updatedAt: new Date() }).where(eq(videoBatches.id, id));
    // Already being processed: nothing more starts.
    resumeBatch(id);
  } else return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  return NextResponse.json({ batch: await batchView(id, viewer) });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
