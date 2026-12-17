import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { previewSchedule } from '@/lib/schedules/preview';
import { ScheduleError } from '@/lib/schedules/errors';

/**
 * POST { id?, kind?, timing?, config? }: dry run — what a schedule would do at its
 * next time, from what is known now. Scans, makes and pays for nothing. A saved
 * schedule by id (what is given replaces what it has), or a new one by kind.
 * Anyone signed in.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) ?? {};
  try {
    return NextResponse.json(await previewSchedule(brand.id, body));
  } catch (err) {
    const e = err instanceof ScheduleError ? err : new ScheduleError(500, err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: e.message }, { status: e.status });
  }
}
