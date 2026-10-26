import { NextResponse } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile, unlink } from 'node:fs/promises';
import { db } from '@/lib/db';
import { clipAssets } from '@/lib/db/schema';
import { notFound, runInBrand } from '@/lib/api/guard';
import { formFile, readUploads } from '@/lib/api/fetchUrl';
import { save } from '@/lib/storage';
import { run as ffmpeg, probeDuration } from '@/lib/render/ffmpeg';

/**
 * Upload a clip of your own — b-roll, a product demo, a screen recording — as
 * a spare asset. It lands beside the generated ones and goes onto the timeline
 * the same way: Replace, which is free.
 *
 * Nothing about the clip has to fit. The renderer trims or holds every clip to
 * its segment's exact duration and crops it to the frame, so any length and any
 * aspect ratio exports cleanly; the length stored here is only a label.
 */

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound('Run not found');

  const form = await req.formData().catch(() => null);
  // A file or an http(s) URL (downloaded with the same 200MB limit).
  const file = await readUploads(() => formFile(form, 'file', { kind: 'video', maxBytes: MAX_UPLOAD_BYTES }));
  if (file instanceof Response) return file;
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'file is required' }, { status: 400 });
  }
  const ext = EXT[file.type];
  if (!ext) {
    return NextResponse.json(
      { error: `unsupported video type "${file.type || 'unknown'}" — use MP4, MOV or WebM` },
      { status: 400 },
    );
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `video is ${(file.size / 1e6).toFixed(0)}MB, the limit is 200MB` },
      { status: 400 },
    );
  }

  const data = Buffer.from(await file.arrayBuffer());
  // Content-addressed: uploading the same file twice stores one copy.
  const digest = createHash('sha256').update(data).digest('hex');
  const saved = await save({ data, ext, key: `upload|${digest}` });

  // A file the browser calls video/mp4 can still be anything. ffmpeg reading a
  // real duration is the check that it will actually render.
  const durationS = await probeDuration(saved.path);
  if (!(durationS > 0)) {
    // Only this upload's own copy: a reused file belongs to an earlier one.
    if (!saved.reused) await unlink(saved.path).catch(() => {});
    return NextResponse.json(
      { error: 'That file could not be read as video.' },
      { status: 400 },
    );
  }

  // A still for the thumbnail and the canvas poster, so the clip is visible
  // before the browser has fetched any of the video.
  let frameUrl: string | null = null;
  const tmp = join(tmpdir(), `upload-frame-${randomUUID()}.jpg`);
  try {
    await ffmpeg([
      '-ss', String(Math.min(0.1, durationS / 2)),
      '-i', saved.path,
      '-frames:v', '1',
      '-vf', 'scale=720:-2',
      '-q:v', '3',
      tmp,
    ]);
    const frame = await save({ data: await readFile(tmp), ext: 'jpg', key: `upload-frame|${digest}` });
    frameUrl = frame.url;
  } catch {
    // No frame is cosmetic: the thumbnail falls back to the video itself.
  } finally {
    await unlink(tmp).catch(() => {});
  }

  const label = (file.name || 'Uploaded clip').replace(/\.[a-z0-9]+$/i, '').slice(0, 80);
  const [asset] = await db
    .insert(clipAssets)
    .values({
      runId,
      label,
      framePrompt: '',
      animationPrompt: '',
      genLength: Math.max(1, Math.round(durationS)),
      frameUrl,
      videoUrl: saved.url,
      state: 'ready',
    })
    .returning();

  return NextResponse.json({ ok: true, asset }, { status: 201 });
}
