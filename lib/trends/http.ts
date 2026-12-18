import { NextResponse } from 'next/server';
import { TrendError } from './store';

/** A TrendError as its answer; anything else is thrown on. */
export function trendErrorResponse(err: unknown): NextResponse {
  if (err instanceof TrendError) return NextResponse.json({ error: err.message }, { status: err.status });
  throw err;
}

export const readJson = async (req: Request): Promise<Record<string, unknown>> => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

/** ?days= and ?min= of the list, kept in range. */
export function listOptions(sp: URLSearchParams) {
  const source = (['all', 'channels', 'keywords'] as const).find((s) => s === sp.get('source')) ?? 'all';
  const days = Number(sp.get('days'));
  const min = Number(sp.get('min'));
  return {
    source,
    withinDays: [2, 7, 30].includes(days) ? days : 7,
    minScore: [2, 3, 5, 10].includes(min) ? min : 3,
  };
}
