import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { segments } from '@/lib/db/schema';
import { updateSegmentPrompts } from '@/lib/queue/editorOps';
import { markSuggestionsTaken } from '@/lib/social/clipQc';
import { notFound, segmentInBrand } from '@/lib/api/guard';

type Segment = typeof segments.$inferSelect;

/** What updateSegmentPrompts refuses with, and the status each one is. */
const KNOWN: Array<[string, number]> = [
  ['Segment not found', 404],
  ['This shot is being generated', 409],
  ['A prompt cannot be empty.', 400],
];

/**
 * Edit a shot's prompts or its on-screen text. Free: nothing is generated.
 * The frame prompt takes effect when the frame is next drawn, the animation
 * prompt when the video is, the on-screen text at the next export. Only the
 * SUBJECT is sent — the style and character text are re-attached on the
 * server, so an edit cannot change the look of the ad.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await segmentInBrand(id))) return notFound('Segment not found');
  const body = await req.json().catch(() => null);
  const frameSubject = typeof body?.frameSubject === 'string' ? body.frameSubject : undefined;
  const animationSubject =
    typeof body?.animationSubject === 'string' ? body.animationSubject : undefined;
  const overlayText = typeof body?.overlayText === 'string' ? body.overlayText : undefined;
  const endFramePrompt = typeof body?.endFramePrompt === 'string' ? body.endFramePrompt.trim() : undefined;
  // The shot whose frame this one's backdrop must match when it is drawn (null = none).
  const setRef = body && 'setRef' in body ? (typeof body.setRef === 'string' && body.setRef ? body.setRef : null) : undefined;
  if (frameSubject === undefined && animationSubject === undefined && overlayText === undefined && endFramePrompt === undefined && setRef === undefined) {
    return NextResponse.json({ error: 'nothing to update' }, { status: 400 });
  }
  if (setRef) {
    const [own] = await db.select({ runId: segments.runId, key: segments.key }).from(segments).where(eq(segments.id, id));
    const [target] = own ? await db.select({ key: segments.key }).from(segments).where(and(eq(segments.runId, own.runId), eq(segments.key, setRef))) : [];
    if (!own || !target || setRef === own.key) return NextResponse.json({ error: 'Pick another shot of this video.' }, { status: 400 });
  }
  try {
    let segment: Segment | undefined;
    // The prompts first: they are the only part that can be refused (shot
    // generating, a prompt left empty), and updateSegmentPrompts checks before
    // it writes — so a refusal leaves the on-screen text and end frame unsaved too.
    if (frameSubject !== undefined || animationSubject !== undefined) {
      segment = await updateSegmentPrompts({ segmentId: id, frameSubject, animationSubject });
      // A check's suggestion the fields now hold is marked taken.
      await markSuggestionsTaken(id).catch(() => {});
    }
    const text: Partial<Pick<Segment, 'overlayText' | 'endFramePrompt' | 'setRef'>> = {};
    if (setRef !== undefined) text.setRef = setRef;
    if (overlayText !== undefined) text.overlayText = overlayText.trim().slice(0, 120) || null;
    // A copied shot's end frame (where it lands): used as is when that frame is next drawn.
    if (endFramePrompt !== undefined) text.endFramePrompt = endFramePrompt || null;
    if (Object.keys(text).length > 0) {
      [segment] = await db
        .update(segments)
        .set({ ...text, updatedAt: new Date() })
        .where(eq(segments.id, id))
        .returning();
      if (!segment) throw new Error('Segment not found');
    }
    return NextResponse.json({ segment });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const known = KNOWN.find(([start]) => message.startsWith(start));
    return NextResponse.json({ error: message }, { status: known ? known[1] : 500 });
  }
}
