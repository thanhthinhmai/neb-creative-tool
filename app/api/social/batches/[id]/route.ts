import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { videoBatches } from '@/lib/db/schema';
import { batchView, resumeBatch, stopBatch } from '@/lib/social/batch';
import { batchInBrand, notFound } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * One batch: each product, its project and run (status, frames to review).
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
  return NextResponse.json({ batch: await batchView(id) });
}

async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await batchInBrand(id))) return notFound('not found');
  const body = await req.json().catch(() => ({}));
  if (body?.action === 'stop') await stopBatch(id);
  else if (body?.action === 'resume') {
    await db.update(videoBatches).set({ status: 'running', updatedAt: new Date() }).where(eq(videoBatches.id, id));
    // Already being processed: nothing more starts.
    resumeBatch(id);
  } else return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  return NextResponse.json({ batch: await batchView(id) });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
