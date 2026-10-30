import { NextResponse } from 'next/server';
import { editInBrand, notFound } from '@/lib/api/guard';
import { renderRun } from '@/lib/render/render';
import { buildPreview, buildRun } from '@/lib/videoEdit/build';
import { undoLast } from '@/lib/videoEdit/project';

export const maxDuration = 600;

/**
 * Buttons on the Edit video page (the same as asking the agent):
 *   POST { action: 'undo' }    the last change undone, preview rendered again
 *   POST { action: 'export' }  the final MP4 rendered (an export version) → { url }
 *   POST { action: 'preview' } the preview rendered again → { url }
 * All free: local ffmpeg.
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
      return NextResponse.json({ undone: what, url: await buildPreview(id) });
    }
    if (body?.action === 'export') {
      const { runId } = await buildRun(id);
      const r = await renderRun(runId);
      return NextResponse.json({ url: r.url, durationS: r.durationS });
    }
    if (body?.action === 'preview') return NextResponse.json({ url: await buildPreview(id) });
    return NextResponse.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
