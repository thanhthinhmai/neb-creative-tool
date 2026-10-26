import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialProjects } from '@/lib/db/schema';
import { analyzeProject } from '@/lib/social/project';
import { stillPreparing, track } from '@/lib/social/background';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * Analyse the reference again from the start: shots, first and last frames,
 * the analysis and the plan (background). For a plan made before shots were
 * copied, which has no frames to copy and no photo checklist.
 */
async function postHandler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await socialInBrand(id);
  if (!project) return notFound('not found');
  if (project.runId) return NextResponse.json({ error: 'Already created.' }, { status: 409 });
  // Only while something really works on it: one left "analysing" by a restart can be tried again.
  if (stillPreparing(project)) {
    return NextResponse.json({ error: 'Already analysing.' }, { status: 409 });
  }
  await db
    .update(socialProjects)
    .set({ status: 'analyzing', error: null, plan: null, updatedAt: new Date() })
    .where(eq(socialProjects.id, id));
  track(id, () => analyzeProject(id));
  return NextResponse.json({ ok: true }, { status: 202 });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
