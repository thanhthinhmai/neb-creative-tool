import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { runs, socialProjects } from '@/lib/db/schema';
import { bedSourceForProject } from '@/lib/voice/bed';
import { notFound, runInBrand } from '@/lib/api/guard';
import { getVoice } from '@/lib/domain/voices';
import { transcribeRunSound } from '@/lib/providers/transcribe';
import { speakLines } from '@/lib/voice/speak';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * A voiced clone's lines, edited after the run was made: [{ index, text }]
 * and optionally another voice. Only changed lines are read again (the takes
 * are cached); the run's sound is replaced and written down again. The video
 * must be exported again to carry it.
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  if (!run.voiceLines?.length) return NextResponse.json({ error: 'This run has no voiceover lines to edit.' }, { status: 400 });
  const voiceId = typeof body?.voiceId === 'string' ? body.voiceId : run.voiceLinesVoiceId;
  if (!voiceId || !getVoice(voiceId)) return NextResponse.json({ error: 'unknown voice' }, { status: 400 });
  const edits = new Map<number, string>(
    (Array.isArray(body?.lines) ? body.lines : []).map((e: { index: number; text: string }) => [Number(e.index), String(e.text ?? '').slice(0, 400)]),
  );
  const lines = run.voiceLines.map((l, i) => ({ start: l.start, end: l.end, ref: l.ref, text: edits.has(i) ? edits.get(i)! : l.text }));
  try {
    // The reference's music stays under the new read, as when the clone was made.
    const [social] = await db.select().from(socialProjects).where(eq(socialProjects.runId, id));
    const bed = social ? await bedSourceForProject(social) : null;
    const { audioUrl, placed, words } = await speakLines({ lines, voiceId, seconds: run.audioSeconds ?? Math.max(...lines.map((l) => l.end)), bed });
    await db.update(runs).set({
        audioUrl,
        voiceLines: placed,
        voiceLinesVoiceId: voiceId,
        // A run with captions keeps them on the new read.
        ...(run.words?.length ? { words } : {}),
        script: placed.map((l) => l.text).filter(Boolean).join(' '),
        updatedAt: new Date(),
      }).where(eq(runs.id, id));
    const error = await transcribeRunSound(id);
    return NextResponse.json({ ok: true, audioUrl, transcriptError: error });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
