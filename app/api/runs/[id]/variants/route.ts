import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth/server';
import { notFound, runInBrand } from '@/lib/api/guard';
import { createVariants, currentHook, MAX_VARIANTS, suggestHooks, variantEstimate, variantsOf } from '@/lib/social/variants';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * A/B hook test of a video (lib/social/variants.ts).
 *
 *   GET                                        the test's runs (A = original), the current opening, what a
 *                                              redrawn first shot costs
 *   POST { action: 'suggest', n }              opening ideas, each a different angle (one Claude call; nothing generated)
 *   POST { action: 'create', variants: [{ overlay?, line?, redrawFirstShot? }] }
 *                                              make the variants: every shot reused; a new first line is read
 *                                              again; a redrawn first shot stops at the frame review
 */

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await runInBrand(id))) return notFound('not found');
  const [variants, hook, redrawCost] = await Promise.all([variantsOf(id), currentHook(id), variantEstimate(id, true)]);
  return NextResponse.json({ variants, hook, redrawCost, max: MAX_VARIANTS });
}

async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await runInBrand(id))) return notFound('not found');
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'suggest') {
      return NextResponse.json({ hooks: await suggestHooks(id, Number(body.n) || 3) });
    }
    if (body?.action === 'create') {
      const user = await currentUser().catch(() => null);
      const list = (Array.isArray(body.variants) ? body.variants : []).map((v: Record<string, unknown>) => ({
        overlay: typeof v.overlay === 'string' ? v.overlay.slice(0, 200) : null,
        line: typeof v.line === 'string' ? v.line.slice(0, 400) : null,
        redrawFirstShot: typeof v.redrawFirstShot === 'string' ? v.redrawFirstShot.slice(0, 600) : null,
      }));
      const { ids } = await createVariants(id, list, user?.id ?? null);
      return NextResponse.json({ ids, variants: await variantsOf(id) }, { status: 201 });
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
