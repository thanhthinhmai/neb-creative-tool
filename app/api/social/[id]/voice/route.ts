import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialProjects } from '@/lib/db/schema';
import { rewriteVoice, transcribeReference } from '@/lib/voice/project';
import { defaultVoiceFor, speakLines } from '@/lib/voice/speak';
import { bedSourceFor } from '@/lib/voice/bed';
import { isNoVoice } from '@/lib/domain/voices';
import { cloneSpans, type StoredPlan } from '@/lib/social/build';
import { retimeLines } from '@/lib/social/timeline';
import type { DetectedShot } from '@/lib/social/video';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * The clone's voice on the plan page:
 *   transcribe  write down what the reference says again, then rewrite our lines
 *   rewrite     our lines again from the reference's (Claude)
 *   listen      read our lines with the chosen voice, to hear before creating (ElevenLabs, cents)
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const p = await socialInBrand(id);
  if (!p) return notFound('not found');
  if (p.runId && body.action !== 'listen') return NextResponse.json({ error: 'This clone has already been created.' }, { status: 409 });
  try {
    if (body.action === 'transcribe') {
      const error = await transcribeReference(id);
      if (error) return NextResponse.json({ error }, { status: 502 });
      await rewriteVoice(id);
    } else if (body.action === 'rewrite') {
      await rewriteVoice(id);
    } else if (body.action === 'listen') {
      if (!p.voiceLines?.some((l) => l.text.trim())) return NextResponse.json({ error: 'No lines to read yet.' }, { status: 400 });
      if (isNoVoice(p.voiceId)) return NextResponse.json({ error: 'Voice is set to None — pick a voice to listen.' }, { status: 400 });
      // Heard as it will be in the video: on the clone's timeline (skipped shots, extra scenes), no line dropped.
      const plan = p.plan as unknown as StoredPlan | null;
      const detected = ((p.analysis as { detected?: DetectedShot[] } | null)?.detected ?? []) as DetectedShot[];
      const timeline = plan && detected.length ? cloneSpans(plan, detected) : null;
      const seconds = timeline?.total || p.durationS;
      const lines = timeline ? retimeLines(p.voiceLines, timeline.spans, seconds) : p.voiceLines;
      // With the reference's music under it when the clone will have it (audio source = voice, no music chosen).
      const bed = bedSourceFor({ ...p, audioSource: 'voice' }, timeline?.spans ?? null);
      const { audioUrl } = await speakLines({ lines, voiceId: p.voiceId ?? defaultVoiceFor(p.adKind), seconds, bed });
      return NextResponse.json({ audioUrl });
    } else {
      return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
  const [updated] = await db.select().from(socialProjects).where(eq(socialProjects.id, id));
  return NextResponse.json({ project: updated });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
