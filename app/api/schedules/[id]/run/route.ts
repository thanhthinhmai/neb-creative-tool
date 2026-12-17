import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { getSchedule } from '@/lib/schedules/store';
import { runSchedule } from '@/lib/schedules/run';

/**
 * Run a schedule now (owner), whatever its time; its next time does not move.
 * A batch or a clone starts videos that stop at their frame review. 409 when it
 * is already running.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  const { id } = await ctx.params;
  const s = brand && /^[0-9a-f-]{36}$/i.test(id) ? await getSchedule(brand.id, id) : null;
  if (!s) return NextResponse.json({ error: 'That schedule is gone — reload the page.' }, { status: 404 });
  const runId = await runSchedule(s.id, 'now');
  if (!runId) return NextResponse.json({ error: 'It is running already.' }, { status: 409 });
  return NextResponse.json({ runId }, { status: 202 });
}
