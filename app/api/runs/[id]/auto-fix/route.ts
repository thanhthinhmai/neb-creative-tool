import { NextResponse } from 'next/server';
import { notFound, runInBrand } from '@/lib/api/guard';
import { autoFixRun, previewAutoFix, resumeAutoFix, stopAutoFix } from '@/lib/queue/autoFix';
import { restoreMotion } from '@/lib/social/motionRisk';
import { readAutoFixSettings } from '@/lib/settings/autoFix';
import { saveRounds } from '@/lib/queue/qcRounds';
import { db } from '@/lib/db';
import { segments } from '@/lib/db/schema';
import { and, eq } from 'drizzle-orm';

/**
 * The QC auto-fix of one run (lib/queue/autoFix.ts).
 *   GET ?preview=1  what a sweep would do now — per red shot: the fault, the fix and
 *         its credits, or why it would stop — without queueing anything (works with
 *         the auto-fix off; the rounds it needs still run and are kept)
 *   GET   the whole-run rounds and the auto-fix state (runs.qc_rounds); each shot's
 *         fixes are in GET /api/runs/{id} → costs[segmentId].autoFix
 *   PATCH { segmentId, keep: boolean }  keep a shot as it is (the auto-fix skips it) or let it be fixed again. Free;
 *         keeping one sweeps the run again (auto-fix on, at the frame review or after the clips), which may
 *         approve the frames (autopilot / Auto approve) or queue fixes of other red shots.
 *   PATCH { segmentId, restoreMotion: true }  put back the motion text the motion plan rewrote. Free.
 *   POST  sweep the run now instead of waiting for its next job — e.g. right
 *         after turning the auto-fix on. Answers at once; the sweep (rounds,
 *         queued fixes) goes on in the background. Paid: it may queue regenerations.
 *         After Stop auto-fix it resumes the run (a QC agent review it ended starts again).
 *   DELETE  Stop auto-fix: the run stays as it is now. The takes the auto-fix and the QC
 *         agent queued are cancelled (queued ones refunded), the export the autopilot
 *         started too, and a QC agent at work leaves within seconds. Nothing more is fixed,
 *         approved or exported on its own until POST. Free.
 */
export const maxDuration = 600;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  if (new URL(req.url).searchParams.get('preview')) {
    const preview = await previewAutoFix(id);
    const [after] = [await runInBrand(id)];
    return NextResponse.json({ enabled: readAutoFixSettings().enabled, ...preview, qcRounds: after?.qcRounds ?? null });
  }
  return NextResponse.json({ enabled: readAutoFixSettings().enabled, status: run.status, qcRounds: run.qcRounds ?? null });
}

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  if (!readAutoFixSettings().enabled) {
    return NextResponse.json({ error: 'The QC auto-fix is off. Turn it on in Settings › QC & auto-fix.' }, { status: 409 });
  }
  if (!['awaiting_frame_review', 'ready'].includes(run.status)) {
    return NextResponse.json({ error: `This run is ${run.status.replace(/_/g, ' ')}: the auto-fix works at the frame review or after the clips are made.` }, { status: 409 });
  }
  void resumeAutoFix(id);
  return NextResponse.json({ ok: true, started: true }, { status: 202 });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  const { cancelled } = await stopAutoFix(id);
  return NextResponse.json({ ok: true, cancelled, qcRounds: (await runInBrand(id))?.qcRounds ?? null });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  const body = await req.json().catch(() => ({}));
  const segmentId = String(body?.segmentId ?? '');
  const [seg] = await db.select({ id: segments.id }).from(segments).where(and(eq(segments.id, segmentId), eq(segments.runId, id)));
  if (!seg) return NextResponse.json({ error: 'No such shot in this run.' }, { status: 400 });
  if (body?.restoreMotion) {
    const ok = await restoreMotion(id, seg.id);
    if (!ok) return NextResponse.json({ error: 'This shot’s motion was not rewritten.' }, { status: 400 });
    return NextResponse.json({ ok: true, qcRounds: (await runInBrand(id))?.qcRounds ?? null });
  }
  const keep = new Set(run.qcRounds?.keep ?? []);
  if (body?.keep === false) keep.delete(seg.id);
  else keep.add(seg.id);
  const qcRounds = await saveRounds(id, { keep: [...keep] });
  // Keeping a shot is "good enough, go on": a sweep that stopped on it (tries used up) looks again,
  // and with nothing else red it carries on — the autopilot or an import's Auto approve then
  // approves the frames (it stood still before, the run waiting with nothing left to fix).
  if (body?.keep !== false && readAutoFixSettings().enabled && ['awaiting_frame_review', 'ready'].includes(run.status)) void autoFixRun(id);
  return NextResponse.json({ ok: true, qcRounds });
}
