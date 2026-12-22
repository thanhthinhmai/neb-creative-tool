import { NextResponse } from 'next/server';
import { notFound, runInBrand } from '@/lib/api/guard';
import { runMetrics } from '@/lib/runMetricsReport';

/**
 * Where the run's time and its Claude tokens went (lib/runMetrics.ts): each
 * step the worker ran for it, each job by kind, and the Claude calls by task.
 * Free; read from the worker's logs and the jobs table.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await runInBrand(id))) return notFound('not found');
  return NextResponse.json(await runMetrics(id));
}
