import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { duplicateSchedule, ScheduleError } from '@/lib/schedules/store';

/** POST: a copy of the schedule, off, named "(copy)", to change and turn on (owner). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'That schedule is gone — reload the page.' }, { status: 404 });
  try {
    return NextResponse.json({ id: await duplicateSchedule(brand.id, id, auth.user.id) }, { status: 201 });
  } catch (err) {
    const e = err instanceof ScheduleError ? err : new ScheduleError(400, err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: e.message }, { status: e.status });
  }
}
