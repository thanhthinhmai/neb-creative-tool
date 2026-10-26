import { NextResponse } from 'next/server';
import { transcribeRunSound } from '@/lib/providers/transcribe';
import { notFound, runInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/** Write down (again) what the run's sound says — speech-to-text, a few cents. */
async function postHandler(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  // Nothing to send to speech-to-text: the run's state, not the vendor.
  if (!run.audioUrl) return NextResponse.json({ error: 'This run has no sound yet.' }, { status: 409 });
  const error = await transcribeRunSound(id);
  if (error) return NextResponse.json({ error }, { status: 502 });
  return NextResponse.json({ ok: true });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
