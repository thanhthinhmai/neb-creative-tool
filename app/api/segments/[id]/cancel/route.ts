import { NextResponse } from 'next/server';
import { cancelSegmentJobs } from '@/lib/queue/editorOps';
import { notFound, segmentInBrand } from '@/lib/api/guard';

/**
 * Stop this shot's regeneration. Queued: it never starts, its credits come
 * back. Running: the worker stops its vendor calls within a couple of
 * seconds and drops any late result; the shot keeps what it had.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await segmentInBrand(id))) return notFound('Segment not found');
  const stopped = await cancelSegmentJobs(id);
  if (!stopped) return NextResponse.json({ error: 'Nothing is being generated for this shot.' }, { status: 409 });
  return NextResponse.json({ ok: true, stopped });
}
