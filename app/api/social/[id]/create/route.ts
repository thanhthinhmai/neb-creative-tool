import { NextResponse } from 'next/server';
import { createSocialRun } from '@/lib/social/build';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * Turn the plan into a run. The worker draws the generated shots, then stops
 * for the frame review. Body (optional): { imageProvider, videoProvider } —
 * the run's own models, as the VSL wizard picks them (lib/providers/catalog.ts).
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await socialInBrand(id))) return notFound('Social project not found');
  const body = await req.json().catch(() => ({}));
  const pick = (v: unknown) => (typeof v === 'string' && v ? v : null);
  try {
    const { runId } = await createSocialRun(id, {
      imageProvider: pick(body?.imageProvider),
      videoProvider: pick(body?.videoProvider),
    });
    return NextResponse.json({ runId }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Deleted between the check and the build: still a missing project.
    return NextResponse.json({ error: message }, { status: message === 'Social project not found' ? 404 : 400 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
