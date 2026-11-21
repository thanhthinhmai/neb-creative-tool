import { NextResponse } from 'next/server';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { chatMessages, conversations, editProjects, exportVersions, runs } from '@/lib/db/schema';
import { editInBrand, notFound } from '@/lib/api/guard';
import { erasing, previewBuilding, previewErrors, shotSeconds, shotStrip } from '@/lib/videoEdit/build';
import { eraseEstimate } from '@/lib/videoEdit/erase';

/**
 * One edit.
 *   GET     status, the preview, the shots as last built, the chat, the latest export,
 *           the erase areas and, while they are being erased, how far it is;
 *           whether the preview is being rebuilt in the background
 *   PATCH   { name } rename
 *   DELETE  the edit, its run and its chat (the uploaded file stays in storage)
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const edit = await editInBrand(id);
  if (!edit) return notFound('Edit not found.');
  const state = edit.state;
  const shots = edit.runId ? await shotStrip(edit.runId) : [];
  const messages = edit.conversationId
    ? await db
        .select({ id: chatMessages.id, role: chatMessages.role, content: chatMessages.content, activity: chatMessages.activity, createdAt: chatMessages.createdAt })
        .from(chatMessages)
        .where(eq(chatMessages.conversationId, edit.conversationId))
        .orderBy(asc(chatMessages.createdAt))
    : [];
  const [exp] = edit.runId
    ? await db.select({ url: exportVersions.url, createdAt: exportVersions.createdAt }).from(exportVersions).where(eq(exportVersions.runId, edit.runId)).orderBy(desc(exportVersions.createdAt)).limit(1)
    : [];
  return NextResponse.json({
    edit: {
      id: edit.id,
      name: edit.name,
      status: edit.status,
      error: edit.error,
      runId: edit.runId,
      conversationId: edit.conversationId,
      previewUrl: edit.previewUrl,
      previewAt: edit.previewAt,
      sourceUrl: state?.sourceUrl ?? null,
      aspectRatio: state?.aspectRatio ?? null,
      durationS: state ? +state.shots.reduce((n, s) => n + shotSeconds(s), 0).toFixed(2) : null,
      sourceDurationS: state?.durationS ?? null,
      hasSpeech: Boolean(state?.words.length),
      undo: edit.history.length ? edit.history[edit.history.length - 1].what : null,
      exportUrl: exp?.url ?? null,
      exportedAt: exp?.createdAt ?? null,
      erase: state?.erase ?? [],
      /** About how long erasing one area from the whole edit takes, in seconds. */
      eraseEstimateS: state ? eraseEstimate(state, 1) : 0,
      /** While shots are being erased: which shot and how many of its frames are done. */
      erasing: erasing.get(id) ?? null,
      /** The preview is being rebuilt in the background (after erasing, a chat turn or undo). */
      previewBuilding: previewBuilding(id),
      /** Why the last background rebuild failed, if it did. */
      previewError: previewErrors.get(id) ?? null,
    },
    shots,
    messages: messages.map((m) => ({
      id: m.id,
      role: m.role,
      text: ((m.content as { type: string; text?: string }[]) ?? []).map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join(''),
      activity: m.activity,
    })),
  });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const edit = await editInBrand(id);
  if (!edit) return notFound('Edit not found.');
  const body = await req.json().catch(() => ({}));
  const name = String(body?.name ?? '').trim();
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 });
  await db.update(editProjects).set({ name: name.slice(0, 120), updatedAt: new Date() }).where(eq(editProjects.id, id));
  // Videos lists the edit by its run: the same name there.
  if (edit.runId) await db.update(runs).set({ name: name.slice(0, 120) }).where(eq(runs.id, edit.runId));
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const edit = await editInBrand(id);
  if (!edit) return notFound('Edit not found.');
  if (edit.status === 'processing') return NextResponse.json({ error: 'The video is still being analysed: wait for it to finish.' }, { status: 409 });
  await db.delete(editProjects).where(eq(editProjects.id, id));
  if (edit.runId) await db.delete(runs).where(eq(runs.id, edit.runId));
  if (edit.conversationId) await db.delete(conversations).where(eq(conversations.id, edit.conversationId));
  return NextResponse.json({ ok: true });
}
