import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialProjects } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { formFile, readUploads } from '@/lib/api/fetchUrl';

const AUDIO: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
};

const LOCKED = 'This video is already created — change its music in the editor.';

/**
 * Music you have the rights to — never the reference video's. Two uses:
 *   as=bed   (default) a bed under the clone's own sound (the AI voice, …),
 *            ducked while the voice speaks; level = volume (0-1)
 *   as=only  the music IS the sound (no voice)
 * Locked once the video is created (change it in the editor's Music tab then).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const p = await socialInBrand(id);
  if (!p) return notFound('not found');
  if (p.runId) return NextResponse.json({ error: LOCKED }, { status: 409 });
  const form = await req.formData().catch(() => null);
  // A file or an http(s) URL (downloaded with the same 30MB limit).
  const file = await readUploads(() => formFile(form, 'music', { kind: 'audio', maxBytes: 30 * 1024 * 1024 }));
  if (file instanceof Response) return file;
  const only = form?.get('as') === 'only';
  const volume = Number(form?.get('volume'));
  if (!(file instanceof File)) return NextResponse.json({ error: 'No file.' }, { status: 400 });
  const ext = AUDIO[file.type];
  if (!ext) return NextResponse.json({ error: `Unsupported audio "${file.type}" — use MP3, M4A or WAV.` }, { status: 400 });
  if (file.size > 30 * 1024 * 1024) return NextResponse.json({ error: 'Over 30MB.' }, { status: 400 });
  const data = Buffer.from(await file.arrayBuffer());
  const url = (await save({ data, ext, key: `social-music|${createHash('sha256').update(data).digest('hex')}` })).url;
  const [updated] = await db
    .update(socialProjects)
    .set({
      musicUrl: url,
      ...(only ? { audioSource: 'music' as const } : {}),
      ...(Number.isFinite(volume) ? { musicVolume: Math.min(1, Math.max(0, volume)) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(socialProjects.id, id))
    .returning();
  return NextResponse.json({ project: updated });
}

/** The bed's level (0-1). Locked once the video is created, like the music itself. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const p = await socialInBrand(id);
  if (!p) return notFound('not found');
  if (p.runId) return NextResponse.json({ error: LOCKED }, { status: 409 });
  const body = await req.json().catch(() => ({}));
  const volume = Number(body?.volume);
  if (!Number.isFinite(volume)) return NextResponse.json({ error: 'volume 0-1' }, { status: 400 });
  const [updated] = await db
    .update(socialProjects)
    .set({ musicVolume: Math.min(1, Math.max(0, volume)), updatedAt: new Date() })
    .where(eq(socialProjects.id, id))
    .returning();
  return NextResponse.json({ project: updated });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const p = await socialInBrand(id);
  if (!p) return notFound('not found');
  if (p.runId) return NextResponse.json({ error: LOCKED }, { status: 409 });
  // Music that was the whole sound leaves silence, not a sound source that no longer exists.
  await db
    .update(socialProjects)
    .set({ musicUrl: null, ...(p.audioSource === 'music' ? { audioSource: 'none' as const } : {}), updatedAt: new Date() })
    .where(eq(socialProjects.id, id));
  return NextResponse.json({ ok: true });
}
