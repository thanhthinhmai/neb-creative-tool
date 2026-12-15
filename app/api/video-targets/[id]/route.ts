import { NextResponse } from 'next/server';
import { currentBrand } from '@/lib/db/brand';
import { currentUser } from '@/lib/auth/server';
import { errorResponse, readBody, targetFields } from '@/lib/channels/input';
import { projectVisible, runVisible, viewerOf } from '@/lib/channels/access';
import { deleteTarget, getTarget, updateTarget } from '@/lib/channels/targets';

/** The tag, when its video is one this person can see (theirs, or tagged to a channel they manage). */
async function load(id: string) {
  const brand = await currentBrand();
  const t = brand ? await getTarget(brand.id, id) : null;
  if (!t) return null;
  const viewer = viewerOf(await currentUser());
  const seen = t.runId ? await runVisible(viewer, t.runId) : t.projectId ? await projectVisible(viewer, t.projectId) : false;
  return seen ? t : null;
}

/**
 * Change one tag: { caption?, hashtags?, plannedAt?, status?: "planned" | "skipped" }.
 * "skipped" takes it off the channel's To post list; "planned" puts it back. A published
 * tag is not skipped or planned by hand (409): unlink its post on the channel page.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const t = await load(id);
  if (!t) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const body = await readBody(req);
  try {
    const patch = targetFields(body);
    const status = body.status === 'planned' || body.status === 'skipped' ? body.status : undefined;
    if ('status' in body && !status) return NextResponse.json({ error: 'status must be "planned" or "skipped" (published comes from linking the post).' }, { status: 400 });
    if (!Object.keys(patch).length && !status) return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
    return NextResponse.json({ ok: true, target: await updateTarget(t, { ...patch, status }) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Untag: the video is no longer meant for that channel. Refused (409) when it is posted there. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const t = await load(id);
  if (!t) return NextResponse.json({ error: 'not found' }, { status: 404 });
  try {
    await deleteTarget(t);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
