import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { deleteSchedule, ScheduleError, updateSchedule } from '@/lib/schedules/store';

/**
 * One schedule (owner).
 *   PATCH   { name?, enabled?, timing?, config?, pausedUntil? }: change it; a new time,
 *           a pause ("YYYY-MM-DD", the day it comes back; null ends it) or turning it
 *           back on counts the next time from now, or from the end of the pause
 *   DELETE  remove it with its runs (batches it started stay)
 */

async function handle(req: Request, ctx: { params: Promise<{ id: string }> }, what: 'patch' | 'delete') {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'That schedule is gone — reload the page.' }, { status: 404 });
  try {
    if (what === 'delete') await deleteSchedule(brand.id, id);
    else await updateSchedule(brand.id, id, (await req.json().catch(() => ({}))) ?? {});
    return NextResponse.json({ ok: true });
  } catch (err) {
    const e = err instanceof ScheduleError ? err : new ScheduleError(400, err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: e.message }, { status: e.status });
  }
}

export const PATCH = (req: Request, ctx: { params: Promise<{ id: string }> }) => handle(req, ctx, 'patch');
export const DELETE = (req: Request, ctx: { params: Promise<{ id: string }> }) => handle(req, ctx, 'delete');
