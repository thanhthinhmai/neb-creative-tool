import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs, socialProjects } from '@/lib/db/schema';
import { suggestCopy } from '@/lib/static/copy';
import { notFound, staticInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * Word options for an overlay ad, from its picture and what is true of the
 * product: the facts typed on the ad first, else the source video's project.
 */
async function postHandler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const ad = await staticInBrand((await ctx.params).id);
  if (!ad) return notFound('not found');
  const [project] = ad.sourceRunId ? await db.select().from(socialProjects).where(eq(socialProjects.runId, ad.sourceRunId)) : [];
  const [run] = ad.sourceRunId ? await db.select({ name: runs.name, brief: runs.brief }).from(runs).where(eq(runs.id, ad.sourceRunId)) : [];
  try {
    const options = await suggestCopy({
      imageUrl: ad.imageUrl,
      productName: ad.product?.title || project?.productName || run?.name || ad.name,
      facts: ad.product?.facts || project?.productFacts,
      brief: project?.brief ?? run?.brief,
      language: ad.language,
    });
    return NextResponse.json({ options });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
