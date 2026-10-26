import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { clampVolume, DEFAULT_MUSIC_VOLUME } from '@/lib/render/music';
import { notFound, runInBrand } from '@/lib/api/guard';
import { formFile, readUploads } from '@/lib/api/fetchUrl';

/**
 * The editor's music bed: mixed under the video's own sound at export, faded
 * in and out, pushed down while the voice speaks (lib/render/music.ts). Use
 * music you have the rights to.
 *
 *   POST   form { music: file, volume? }  set (or replace) the track
 *   PATCH  { volume }                     its level, 0-1
 *   DELETE                                no music
 * Nothing generates here; Export again to hear it in the file.
 */

const AUDIO: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
};

const NO_EDITOR = 'This video has no editor yet.';

/** The run is the current brand's and has an editor project (GET /api/editor/{runId} makes one). */
async function hasEditor(runId: string): Promise<boolean> {
  if (!(await runInBrand(runId))) return false;
  const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.runId, runId));
  return Boolean(project);
}

export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  // Before the file is read or saved: nothing lands in public/generated for a video that is not there.
  if (!(await hasEditor(runId))) return notFound(NO_EDITOR);
  const form = await req.formData().catch(() => null);
  // A file or an http(s) URL (downloaded with the same 30MB limit).
  const file = await readUploads(() => formFile(form, 'music', { kind: 'audio', maxBytes: 30 * 1024 * 1024 }));
  if (file instanceof Response) return file;
  if (!(file instanceof File)) return NextResponse.json({ error: 'No file.' }, { status: 400 });
  const ext = AUDIO[file.type];
  if (!ext) return NextResponse.json({ error: `Unsupported audio "${file.type}" — use MP3, M4A or WAV.` }, { status: 400 });
  if (file.size > 30 * 1024 * 1024) return NextResponse.json({ error: 'Over 30MB.' }, { status: 400 });
  const data = Buffer.from(await file.arrayBuffer());
  const url = (await save({ data, ext, key: `editor-music|${createHash('sha256').update(data).digest('hex')}` })).url;
  const volume = Number(form?.get('volume'));
  const [updated] = await db
    .update(projects)
    .set({ musicUrl: url, musicVolume: Number.isFinite(volume) ? clampVolume(volume) : DEFAULT_MUSIC_VOLUME, updatedAt: new Date() })
    .where(eq(projects.runId, runId))
    .returning();
  if (!updated) return notFound(NO_EDITOR);
  return NextResponse.json({ project: updated });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound(NO_EDITOR);
  const body = await req.json().catch(() => ({}));
  if (!Number.isFinite(Number(body?.volume))) return NextResponse.json({ error: 'volume 0-1' }, { status: 400 });
  const [updated] = await db
    .update(projects)
    .set({ musicVolume: clampVolume(Number(body.volume)), updatedAt: new Date() })
    .where(eq(projects.runId, runId))
    .returning();
  if (!updated) return notFound(NO_EDITOR);
  return NextResponse.json({ project: updated });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound(NO_EDITOR);
  const [updated] = await db.update(projects).set({ musicUrl: null, updatedAt: new Date() }).where(eq(projects.runId, runId)).returning();
  if (!updated) return notFound(NO_EDITOR);
  return NextResponse.json({ project: updated });
}
