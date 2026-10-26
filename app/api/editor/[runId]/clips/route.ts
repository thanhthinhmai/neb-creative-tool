import { NextResponse } from 'next/server';
import { enqueueCreateClip } from '@/lib/queue/editorOps';
import { InsufficientCredits } from '@/lib/db/credits';
import { usableGenLengths, type GenLength } from '@/lib/domain/types';
import { getStyle } from '@/lib/domain/styles';
import { notFound, runInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * "New clip" — charges, enqueues, returns 202. The asset row appears straight
 * away in state "queued" so the editor can show it generating; the worker fills
 * in the frame and the video. Replace can then swap it into a timeline slot.
 */
async function postHandler(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound('Run not found');
  const body = await req.json().catch(() => null);

  const description = String(body?.description ?? '').trim();
  const genLength = Number(body?.genLength);
  const styleId = body?.styleId ? String(body.styleId) : null;
  const writePrompts = body?.writePrompts !== false;

  if (!description && writePrompts) {
    return NextResponse.json({ error: 'Describe the clip you want.' }, { status: 400 });
  }
  if (!usableGenLengths().includes(genLength as GenLength)) {
    return NextResponse.json(
      { error: `length must be one of ${usableGenLengths().join(', ')} seconds` },
      { status: 400 },
    );
  }
  if (styleId && !getStyle(styleId)) {
    return NextResponse.json({ error: `unknown style "${styleId}"` }, { status: 400 });
  }

  try {
    const result = await enqueueCreateClip({
      runId,
      description,
      genLength: genLength as GenLength,
      styleId,
      identityFrameUrl: body?.identityFrameUrl ?? null,
      writePrompts,
      framePrompt: body?.framePrompt,
      animationPrompt: body?.animationPrompt,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 202 });
  } catch (err) {
    if (err instanceof InsufficientCredits) {
      return NextResponse.json({ error: err.message }, { status: 402 });
    }
    // Deleted between the check above and the charge.
    if (err instanceof Error && err.message === 'Run not found') return notFound('Run not found');
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
