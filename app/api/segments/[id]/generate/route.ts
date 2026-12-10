import { NextResponse } from 'next/server';
import { keepShot } from '@/lib/queue/autoFix';
import { cropInFrame, editClip, enqueueRegenerate, recheckClip, replaceSegmentVideo, restoreClip, restoreFrames, stillFromFrame } from '@/lib/queue/editorOps';
import { InsufficientCredits } from '@/lib/db/credits';
import { recheckFrames } from '@/lib/social/clipQc';
import { cleanBox, recordMiss } from '@/lib/social/qcMisses';
import { REGEN_MODES, type RegenMode } from '@/lib/domain/pricing';
import { isUuid, notFound, segmentInBrand } from '@/lib/api/guard';
import { withIdempotency } from '@/lib/api/idempotency';
import { probeFrames } from '@/lib/render/ffmpeg';
import { localPath } from '@/lib/storage';
import { modelChoiceProblem, normalizeImageChoice, normalizeVideoChoice } from '@/lib/providers/catalog';

const VALID = new Set<RegenMode>(REGEN_MODES.map((m) => m.mode));

/**
 * The model the user picked for this one take (the "with" select on a failed
 * check): `imageProvider` / `videoProvider`, ids from /api/image-models and
 * /api/video-models. The run keeps its own models. Absent or "" = the run's.
 * Throws "Model: …" (400) for one that is unknown or not ready.
 */
async function pickedModels(body: unknown): Promise<{ imageProvider?: string; videoProvider?: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const imageProvider = typeof b.imageProvider === 'string' ? normalizeImageChoice(b.imageProvider) : null;
  const videoProvider = typeof b.videoProvider === 'string' ? normalizeVideoChoice(b.videoProvider) : null;
  if (!imageProvider && !videoProvider) return {};
  // Each picked model on its own: the run's other model being mock or signed out must not block it.
  // (The shot's frame is already drawn, so "a real video model needs real frames" is not this check's to say.)
  const videoProblem = videoProvider ? await modelChoiceProblem(null, videoProvider) : null;
  const problem =
    (await modelChoiceProblem(imageProvider, null)) ?? (videoProblem?.startsWith('A real video model needs real starter frames') ? null : videoProblem);
  if (problem) throw new Error(`Model: ${problem}`);
  return { ...(imageProvider ? { imageProvider } : {}), ...(videoProvider ? { videoProvider } : {}) };
}

const ACTIONS = new Set([
  'regenerate', 'replace', 'still', 'redraw_frame', 'zoom_out', 'restore_frames', 'recheck_frames',
  'crop_in', 'clip_info', 'preview_clip', 'edit_clip', 'restore_clip', 'recheck_clip', 'continue', 'report_miss',
]);

/** The actions that call Claude: a failure they do not name is the vendor's (502). */
const VENDOR_ACTIONS = new Set(['recheck_frames', 'recheck_clip', 'report_miss']);

/**
 * What lib/queue/editorOps.ts and lib/social/clipQc.ts throw, by the start of
 * the message: gone → 404, the shot's state does not allow it → 409, a bad
 * request → 400. Anything else is unexpected (500), or the vendor's (502).
 */
const KNOWN: Array<[string, number]> = [
  ['Segment not found', 404],
  ['Run not found', 404],
  ['Clip not found', 404],
  ['That version is no longer kept.', 404],
  ['That clip is no longer kept.', 404],
  ['This shot is already being generated.', 409],
  ['This shot is being generated', 409],
  ['That clip has not finished generating', 409],
  ['There is no clip before this shot to continue from.', 409],
  ['This shot has no clip to check.', 409],
  ['This shot has no frame to check.', 409],
  ['This shot has no starter frame to use.', 409],
  ['This clip was made before the original was kept', 409],
  ['The frame check did not find this frame too far', 409],
  ['Clip belongs to a different run', 400],
  ['Describe what is wrong', 400],
  ['Out of tries', 409],
  ['This run is a QC test', 400],
  ['The stretch kept must be at least', 400],
  ['The check did not finish', 502],
  ['Model: ', 400],
];

/**
 * Regenerate or replace a single clip.
 *
 * Regenerate validates, charges and enqueues, then returns 202 — the vendor
 * call happens on the worker, because a real generation runs for minutes and
 * would blow the HTTP timeout with the credits already spent. The editor polls
 * the segment's state (`queued` -> `frame_working` -> `video_working` ->
 * `video_ready`) to follow it.
 *
 * Replace is synchronous: it moves a pointer and generates nothing.
 */
async function postHandler(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const owned = await segmentInBrand(id);
  if (!owned) return notFound('Segment not found');
  const action = String(body?.action ?? 'regenerate');
  if (!ACTIONS.has(action)) return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });

  try {
    if (action === 'clip_info') {
      // The model's clip in frames, for the clip edit's frame counts (ClipTools). Read only.
      const file = owned.segment.rawVideoUrl ? localPath(owned.segment.rawVideoUrl) : null;
      if (!file) return NextResponse.json({ error: 'This shot has no kept clip to read.' }, { status: 409 });
      return NextResponse.json({ ok: true, ...(await probeFrames(file)), shotFps: 30 });
    }
    if (action === 'replace') {
      const assetId = String(body?.assetId ?? '');
      if (!assetId) return NextResponse.json({ error: 'assetId is required' }, { status: 400 });
      if (!isUuid(assetId)) return notFound('Clip not found');
      await replaceSegmentVideo({ segmentId: id, assetId });
      // Replacing points a slot at an already-generated clip. Nothing runs, so
      // nothing is charged.
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'still') {
      // The approved frame as the clip, with a slow push. Local ffmpeg: free.
      await stillFromFrame(id);
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'redraw_frame') {
      // The frame review: a new starter frame from the saved prompts, no video.
      const result = await enqueueRegenerate({ segmentId: id, mode: 'edit_prompts', frameOnly: true, ...(await pickedModels(body)) });
      return NextResponse.json({ ok: true, ...result }, { status: 202 });
    }

    if (action === 'zoom_out') {
      // The frame check's fix for a frame drawn too close: that picture stepped back, nothing else.
      const which = body?.frame === 'end' ? 'end' : 'start';
      const result = await enqueueRegenerate({ segmentId: id, mode: 'video_only', zoomOut: which });
      return NextResponse.json({ ok: true, ...result }, { status: 202 });
    }

    if (action === 'restore_frames') {
      // An earlier version of the frames, put back. Nothing is drawn: free.
      await restoreFrames(id, Number(body?.index ?? -1));
      // Chosen by a person: the auto-fix keeps it as it is from now on.
      await keepShot(id).catch(() => {});
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'recheck_frames') {
      // The frame check again, after the prompts changed. Claude only: no image is made.
      const frameQc = await recheckFrames(id);
      return NextResponse.json({ ok: true, credits: 0, frameQc });
    }

    if (action === 'crop_in') {
      // A frame drawn too far, cropped to the reference's size on our own pixels. Local: free, and done now.
      await cropInFrame(id, body?.frame === 'end' ? 'end' : 'start');
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'preview_clip' || action === 'edit_clip') {
      // The clip cut again from the vendor's clip with this edit. Local ffmpeg:
      // free. A preview is only made; an edit becomes the shot's clip.
      const { videoUrl } = await editClip(id, body?.post ?? null, action === 'edit_clip');
      // A clip cut by hand: the auto-fix keeps it (on the Rays clone it once regenerated over a chosen stretch).
      if (action === 'edit_clip') await keepShot(id).catch(() => {});
      return NextResponse.json({ ok: true, credits: 0, videoUrl });
    }

    if (action === 'restore_clip') {
      // An earlier clip, with the frames and motion that made it, put back: free.
      await restoreClip(id, Number(body?.index ?? -1));
      await keepShot(id).catch(() => {});
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'recheck_clip') {
      // The clip check again, on the clip the shot has now. Claude only.
      await recheckClip(id);
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'report_miss') {
      // A problem the user saw that the check passed: kept for every later check of
      // this shot (and the template's next clones), then the check runs again. Claude only.
      const stage = body?.stage === 'frame' ? 'frame' : 'clip';
      // The area the user boxed on the start or end frame, when they marked one.
      const box = cleanBox(body?.region?.box);
      const region = box ? { frame: body?.region?.frame === 'end' ? ('end' as const) : ('start' as const), box } : null;
      await recordMiss(id, stage, String(body?.note ?? ''), region);
      // Saved either way; a recheck that fails is said, not hidden behind "ok".
      try {
        if (stage === 'clip') await recheckClip(id);
        else await recheckFrames(id);
      } catch (err) {
        return NextResponse.json({ ok: true, credits: 0, checkError: err instanceof Error ? err.message : String(err) });
      }
      return NextResponse.json({ ok: true, credits: 0 });
    }

    if (action === 'continue') {
      // Start from the last frame of the clip before: a video, no new frame.
      const result = await enqueueRegenerate({ segmentId: id, mode: 'video_only', continueFromPrevious: true });
      return NextResponse.json({ ok: true, ...result }, { status: 202 });
    }

    const mode = String(body?.mode ?? '') as RegenMode;
    if (!VALID.has(mode)) {
      return NextResponse.json({ error: `unknown regenerate mode "${mode}"` }, { status: 400 });
    }
    if (mode === 'fix_with_ai' && !String(body?.note ?? '').trim()) {
      return NextResponse.json(
        { error: 'Describe what is wrong with the clip.' },
        { status: 400 },
      );
    }

    const result = await enqueueRegenerate({
      segmentId: id,
      mode,
      framePrompt: body?.framePrompt,
      animationPrompt: body?.animationPrompt,
      note: body?.note,
      ...(await pickedModels(body)),
    });
    return NextResponse.json({ ok: true, ...result }, { status: 202 });
  } catch (err) {
    if (err instanceof InsufficientCredits) {
      return NextResponse.json({ error: err.message }, { status: 402 });
    }
    const message = err instanceof Error ? err.message : String(err);
    const known = KNOWN.find(([start]) => message.startsWith(start));
    const status = known ? known[1] : VENDOR_ACTIONS.has(action) ? 502 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
