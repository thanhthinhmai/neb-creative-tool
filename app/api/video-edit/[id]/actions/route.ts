import { NextResponse } from 'next/server';
import { editInBrand, notFound } from '@/lib/api/guard';
import { renderRun } from '@/lib/render/render';
import { buildRun, previewInBackground } from '@/lib/videoEdit/build';
import { cleanAreas, eraseEstimate, sourceStill } from '@/lib/videoEdit/erase';
import { changeState, newShotId, undoLast } from '@/lib/videoEdit/project';

export const maxDuration = 800;

/**
 * Buttons on the Edit video page (the same as asking the agent):
 *   POST { action: 'undo' }    the last change undone, preview rendered again
 *   POST { action: 'export' }  the final MP4 rendered (an export version) → { url }
 *   POST { action: 'preview' } the preview rendered again → { url }
 *   POST { action: 'still', shot }  a still of the source in that shot (from 1), to draw erase areas on → { url, t, shot }
 *   POST { action: 'erase', areas } erase these boxes (fractions of the frame) from every shot, [] = none
 *                                   → 202 { started, estimateS } at once; the preview is rebuilt in the
 *                                   background (slow: LaMa, frame by frame). Follow GET's `erasing`,
 *                                   `previewBuilding` and `previewError`.
 * All free: local ffmpeg and the local erase model.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const edit = await editInBrand(id);
  if (!edit) return notFound('Edit not found.');
  if (edit.status !== 'ready') return NextResponse.json({ error: 'The video is not ready yet.' }, { status: 409 });
  const body = await req.json().catch(() => ({}));
  try {
    if (body?.action === 'undo') {
      const what = await undoLast(id);
      if (!what) return NextResponse.json({ error: 'There is nothing to undo.' }, { status: 409 });
      return NextResponse.json({ undone: what, url: await previewInBackground(id) });
    }
    if (body?.action === 'export') {
      const { runId } = await buildRun(id);
      const r = await renderRun(runId);
      return NextResponse.json({ url: r.url, durationS: r.durationS });
    }
    if (body?.action === 'preview') return NextResponse.json({ url: await previewInBackground(id) });
    if (body?.action === 'still') {
      const state = edit.state!;
      const n = Math.min(Math.max(1, Math.round(Number(body?.shot) || 1)), state.shots.length);
      const shot = state.shots[n - 1];
      const t = +((shot.from + shot.to) / 2).toFixed(2);
      return NextResponse.json({ url: await sourceStill(state, t, 720), t, shot: n });
    }
    if (body?.action === 'erase') {
      let areas: ReturnType<typeof cleanAreas>;
      try {
        areas = cleanAreas(body?.areas);
      } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
      }
      const erase = areas.map((a) => ({ id: newShotId(), ...a }));
      await changeState(id, areas.length ? `erasing ${areas.length} area${areas.length > 1 ? 's' : ''}` : 'removed the erasing', (st) => {
        st.erase = erase;
      });
      // Can take many minutes: not tied to this request, the page follows it through GET.
      void previewInBackground(id).catch(() => {});
      return NextResponse.json({ started: true, estimateS: eraseEstimate({ ...edit.state!, erase }) }, { status: 202 });
    }
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
