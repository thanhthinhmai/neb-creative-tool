import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs } from '@/lib/db/schema';

/** A reviewer's verdict on one shared video: { status: approved | changes, comment, by }. Needs only the share token. */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!/^[0-9a-f]{24}$/.test(token)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const [run] = await db.select({ id: runs.id }).from(runs).where(eq(runs.shareToken, token));
  if (!run) return NextResponse.json({ error: 'This link is no longer shared.' }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  if (body.status !== 'approved' && body.status !== 'changes') return NextResponse.json({ error: 'bad verdict' }, { status: 400 });
  const comment = String(body.comment ?? '')
    .trim()
    .slice(0, 2000);
  if (body.status === 'changes' && !comment) return NextResponse.json({ error: 'Say what to change.' }, { status: 400 });
  const review = {
    status: body.status as 'approved' | 'changes',
    comment,
    by:
      String(body.by ?? '')
        .trim()
        .slice(0, 80) || 'Reviewer',
    at: new Date().toISOString(),
  };
  await db.update(runs).set({ review }).where(eq(runs.id, run.id));
  return NextResponse.json({ review });
}
