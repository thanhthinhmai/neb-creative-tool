import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { readScheduleSettings, saveScheduleSettings } from '@/lib/schedules/limits';

/**
 * Limits for all schedules together (lib/schedules/limits.ts).
 *   GET                 { maxPerDay }  anyone signed in
 *   PATCH { maxPerDay } videos a day all schedules may start together; null = no limit (owner)
 */

export async function GET() {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  return NextResponse.json(readScheduleSettings());
}

export async function PATCH(req: Request) {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(saveScheduleSettings(body ?? {}));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
