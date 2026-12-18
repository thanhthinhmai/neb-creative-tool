import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { offerToSchedule } from '@/lib/trends/store';
import { readJson, trendErrorResponse } from '@/lib/trends/http';

/**
 * POST { scheduleId, from: "channel" | "term", id }: offer a trend to a Clone new outliers
 * schedule; it waits at the top of Schedules for a product to be picked. Anyone signed in.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  const b = await readJson(req);
  try {
    const r = await offerToSchedule(brand.id, String(b.scheduleId ?? ''), {
      from: String(b.from ?? ''),
      id: String(b.id ?? ''),
    });
    return NextResponse.json(r, { status: 201 });
  } catch (err) {
    return trendErrorResponse(err);
  }
}
