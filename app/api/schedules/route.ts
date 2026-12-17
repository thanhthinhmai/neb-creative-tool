import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { hasScanSchedule, createSchedule, listSchedules, scheduleChoices, ScheduleError } from '@/lib/schedules/store';
import { openProposals } from '@/lib/schedules/proposals';
import { readScheduleSettings } from '@/lib/schedules/limits';

/**
 * Schedules (/schedules, lib/schedules): jobs that run by themselves at set times.
 *   GET   every schedule with its next time and last runs, what one can pick from
 *         (templates, channels, the computer's time zone), and whether the built-in
 *         daily scan is on (it is, until a scan schedule is on); the outliers clone
 *         schedules offer for a pick; the limit for all schedules. Anyone signed in.
 *   POST  { name, kind, enabled?, timing, config }: add one (owner).
 */

export async function GET() {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ schedules: [], choices: { templates: [], channels: [], library: [], tz: 'UTC' }, builtInScan: true, proposals: [], settings: readScheduleSettings(), canEdit: auth.user.role === 'owner' });
  return NextResponse.json({
    schedules: await listSchedules(brand.id),
    choices: await scheduleChoices(brand.id),
    builtInScan: !(await hasScanSchedule(brand.id)),
    proposals: await openProposals(brand.id),
    settings: readScheduleSettings(),
    canEdit: auth.user.role === 'owner',
  });
}

export async function POST(req: Request) {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  try {
    const id = await createSchedule(brand.id, body ?? {}, auth.user.id);
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    const e = err instanceof ScheduleError ? err : new ScheduleError(400, err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: e.message }, { status: e.status });
  }
}
