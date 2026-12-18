import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { hideTrend, unhideTrend } from '@/lib/trends/store';
import { readJson, trendErrorResponse } from '@/lib/trends/http';

/** POST { url }: hide a video or sound from Trends for everyone; DELETE { url }: show it again. Anyone signed in. */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  try {
    await hideTrend(brand.id, String((await readJson(req)).url ?? ''), auth.user.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return trendErrorResponse(err);
  }
}

export async function DELETE(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand yet.' }, { status: 400 });
  await unhideTrend(brand.id, String((await readJson(req)).url ?? ''));
  return NextResponse.json({ ok: true });
}
