import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/server';
import { currentBrand } from '@/lib/db/brand';
import { ScheduleError } from '@/lib/schedules/errors';
import { cloneProposal, dismissProposal } from '@/lib/schedules/proposals';

/**
 * An outlier a clone schedule offered (owner).
 *   POST { action: 'clone', productIndex }  clone it for that product of the schedule's list
 *                                           (an import batch; it stops at its frame review)
 *   POST { action: 'dismiss' }              never offered again by that schedule
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireUser('owner');
  if (auth.error) return auth.error;
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'clone') return NextResponse.json(await cloneProposal(brand.id, id, body.productIndex, auth.user.id), { status: 201 });
    if (body?.action === 'dismiss') {
      await dismissProposal(brand.id, id, auth.user.id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    const e = err instanceof ScheduleError ? err : new ScheduleError(400, err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: e.message }, { status: e.status });
  }
}
