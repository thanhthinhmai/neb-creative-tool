import { NextResponse } from 'next/server';
import { and, desc, eq, max } from 'drizzle-orm';
import { db } from '@/lib/db';
import { jobs, projects, segments } from '@/lib/db/schema';
import { enqueueExport } from '@/lib/queue/editorOps';
import { upscaleAvailable } from '@/lib/render/upscale';
import { notFound, runInBrand } from '@/lib/api/guard';

/** What enqueueExport refuses with, by the start of the message, and the status each one is. */
const KNOWN: Array<[string, number]> = [
  ['Run not found', 404],
  // The run, or this machine, is not ready for it yet.
  ['This run has no audio master yet.', 409],
  ['Upscaling is not installed on this machine', 409],
];

/** Queue a render. Free, but slow, so it goes to the worker and returns 202. */
export async function POST(req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound('Run not found');
  const body = await req.json().catch(() => null);
  try {
    const result = await enqueueExport(runId, { upscale: body?.upscale === true });
    return NextResponse.json({ ok: true, ...result }, { status: 202 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const known = KNOWN.find(([start]) => message.startsWith(start));
    return NextResponse.json({ error: message }, { status: known ? known[1] : 500 });
  }
}

/** Where the render is up to, and the file once it exists. */
export async function GET(_req: Request, ctx: { params: Promise<{ runId: string }> }) {
  const { runId } = await ctx.params;
  if (!(await runInBrand(runId))) return notFound('Run not found');

  const [latest] = await db
    .select()
    .from(jobs)
    .where(and(eq(jobs.runId, runId), eq(jobs.kind, 'render_export')))
    .orderBy(desc(jobs.createdAt))
    .limit(1);

  const [project] = await db.select().from(projects).where(eq(projects.runId, runId));
  const [{ lastEdit }] = await db
    .select({ lastEdit: max(segments.updatedAt) })
    .from(segments)
    .where(eq(segments.runId, runId));

  // Does the file still show the ad as it is? Not when a clip, a frame or a
  // shot's text changed after the render read them, nor when the captions,
  // headline, music or speed did (the project). An export from before
  // exportedAt was recorded is treated as old.
  const exportedAt = project?.exportedAt ?? null;
  const outdatedBecause = !project?.exportUrl
    ? 'no export yet'
    : !exportedAt
      ? 'exported before changes were tracked'
      : lastEdit && lastEdit > exportedAt
        ? 'a clip or shot changed since'
        : project.updatedAt > exportedAt
          ? 'captions, music or speed changed since'
          : (project.exportSpeed ?? 1) !== project.speed
            ? 'the speed changed since'
            : null;

  return NextResponse.json({
    status: latest?.status ?? 'none',
    error: latest?.error ?? null,
    exportUrl: project?.exportUrl ?? null,
    // The speed that file was rendered at, so the editor can say when the
    // chosen speed has changed since and the download is out of date.
    exportSpeed: project?.exportSpeed ?? null,
    // The download is behind the editor: Download renders afresh first.
    outdated: outdatedBecause !== null,
    outdatedBecause,
    // A finished job whose project has no url means the render wrote nothing.
    stale: Boolean(latest && ['queued', 'running'].includes(latest.status)),
    // Whether "Sharpen" can be offered: Real-ESRGAN is installed on this machine.
    upscaleAvailable: upscaleAvailable(),
  });
}
