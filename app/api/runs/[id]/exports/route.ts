import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { exportVersions, jobs, projects } from '@/lib/db/schema';
import { enqueueExport } from '@/lib/queue/editorOps';
import { EXPORT_RATIOS, fitFor } from '@/lib/render/render';
import { isUuid, notFound, runInBrand } from '@/lib/api/guard';

/**
 * A video's exports, kept (export_versions), and its other formats.
 *
 *   GET                                   every export, newest first; which one is current; the formats
 *   POST  { ratios: ['4:5','1:1','16:9'], own?: true }
 *                                         render those formats from the same clips (free, local; queued to the
 *                                         worker); own: re-export its own format first
 *   PATCH { versionId }                   put an earlier export of its own format back as the current one
 *                                         (what the editor, library, download and review link show)
 */

async function state(runId: string) {
  const run = await runInBrand(runId);
  if (!run) return null;
  const [project] = await db.select({ exportUrl: projects.exportUrl }).from(projects).where(eq(projects.runId, runId));
  const versions = await db.select().from(exportVersions).where(eq(exportVersions.runId, runId)).orderBy(desc(exportVersions.createdAt));
  const [job] = await db
    .select({ status: jobs.status, payload: jobs.payload, error: jobs.error })
    .from(jobs)
    .where(and(eq(jobs.runId, runId), eq(jobs.kind, 'render_export')))
    .orderBy(desc(jobs.createdAt))
    .limit(1);
  return {
    name: run.name,
    aspectRatio: run.aspectRatio,
    current: project?.exportUrl ?? null,
    // An export from before versions were kept is still the current one: shown as such.
    versions: versions.map((v) => ({ ...v, current: v.url === project?.exportUrl })),
    ratios: EXPORT_RATIOS.map((r) => ({ ratio: r, own: r === run.aspectRatio, fit: fitFor(run.aspectRatio, r), latest: versions.find((v) => v.aspectRatio === r)?.id ?? null })),
    rendering: job && ['queued', 'running'].includes(job.status) ? { status: job.status, ratios: (job.payload?.ratios as string[] | undefined) ?? [] } : null,
    lastError: job?.status === 'failed' ? job.error : null,
  };
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const s = await state(id);
  if (!s) return notFound('not found');
  return NextResponse.json(s);
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const run = await runInBrand(id);
  if (!run) return notFound('not found');
  const ratios = (Array.isArray(body?.ratios) ? body.ratios : []).filter(
    (r: unknown): r is string => typeof r === 'string' && (EXPORT_RATIOS as readonly string[]).includes(r) && r !== run.aspectRatio,
  );
  const own = body?.own === true;
  if (!ratios.length && !own) return NextResponse.json({ error: 'Pick at least one other format.' }, { status: 400 });
  try {
    const { jobId } = await enqueueExport(id, { ratios, onlyRatios: !own });
    return NextResponse.json({ ok: true, jobId, ...(await state(id)) }, { status: 202 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  if (!(await runInBrand(id))) return notFound('not found');
  const versionId = String(body?.versionId ?? '');
  if (!isUuid(versionId)) return notFound('No such export.');
  const [v] = await db
    .select()
    .from(exportVersions)
    .where(and(eq(exportVersions.id, versionId), eq(exportVersions.runId, id)));
  if (!v) return NextResponse.json({ error: 'No such export.' }, { status: 404 });
  if (!v.native) return NextResponse.json({ error: 'Only an export in the video’s own format can be made the current one.' }, { status: 400 });
  // Its time as the export time: an edit made after it still shows the file as out of date.
  await db
    .update(projects)
    .set({ exportUrl: v.url, exportSpeed: v.speed, exportedAt: v.createdAt })
    .where(eq(projects.runId, id));
  return NextResponse.json({ ok: true, ...(await state(id)) });
}
