import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { runVisible, viewerOf, visibleChannel } from '@/lib/channels/access';
import { errorResponse, readBody } from '@/lib/channels/input';
import { confirmSuggestion, dismissSuggestion, getSuggestion } from '@/lib/channels/suggest';

/**
 * A suggested app video for a post a scan found on one of our channels
 * ("Suggested: <video> [Confirm] [Not this]" on the channel page).
 *   POST { action: "confirm" }   link the post to that video, as Link to app video
 *                                does: its tag on the channel becomes published
 *   POST { action: "dismiss" }   Not this: never suggested again for that post
 * The channel must be one this person sees, and the video one they may see.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const brand = await currentBrand();
  const user = await currentUser();
  const viewer = viewerOf(user);
  const row = brand ? await getSuggestion(brand.id, id) : null;
  if (!brand || !row || !(await visibleChannel(brand.id, row.channel.id, viewer)) || !(await runVisible(viewer, row.s.runId)))
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await readBody(req);
  try {
    if (body.action === 'confirm') return NextResponse.json({ ok: true, ...(await confirmSuggestion(brand.id, id, user?.id ?? null)) });
    if (body.action === 'dismiss') {
      await dismissSuggestion(id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'action must be "confirm" or "dismiss".' }, { status: 400 });
  } catch (err) {
    return errorResponse(err);
  }
}
