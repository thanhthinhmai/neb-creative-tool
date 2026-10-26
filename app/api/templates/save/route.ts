import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs, segments, socialProjects, socialTemplates, templateSaves } from '@/lib/db/schema';
import { saveTemplateFromProject } from '@/lib/social/template';
import { currentUser } from '@/lib/auth/server';
import { stampCreator } from '@/lib/library/creator';
import { withIdempotency } from '@/lib/api/idempotency';

/**
 * Save a finished video as a template, in the background — it makes several
 * model calls per shot and takes minutes, so the page can be left meanwhile.
 *
 *   POST { projectId, name, productKind?, description? }
 *        → the save (status working). The reasons a video cannot be a template
 *          are checked first, before anything is spent. A save already running
 *          for the video is returned rather than started again.
 *   GET  ?projectId=…  → the latest save of that video: working | done (templateId) | failed (error)
 */

/** A save still "working" after this was cut off (the app restarted). */
const STALE_MS = 25 * 60_000;

type Save = typeof templateSaves.$inferSelect;

function view(s: Save) {
  const stale = s.status === 'working' && Date.now() - s.updatedAt.getTime() > STALE_MS;
  return {
    id: s.id,
    projectId: s.projectId,
    name: s.name,
    status: stale ? ('failed' as const) : s.status,
    templateId: s.templateId,
    error: stale ? 'The save was interrupted (the app restarted). Save it again.' : s.error,
    startedAt: s.createdAt.toISOString(),
  };
}

/** Why this video cannot be a template, before any model call; null when it can. */
async function cannotSave(projectId: string, brandId: string): Promise<string | null> {
  const [p] = await db.select().from(socialProjects).where(eq(socialProjects.id, projectId));
  if (!p || p.brandId !== brandId) return 'Video not found.';
  if (!p.runId) return 'Create the video first: a template is saved from a finished video.';
  const [run] = await db.select({ audioSeconds: runs.audioSeconds, status: runs.status }).from(runs).where(eq(runs.id, p.runId));
  if (!run) return 'Video not found.';
  const segs = await db.select({ videoUrl: segments.videoUrl }).from(segments).where(eq(segments.runId, p.runId));
  if (!segs.length) return 'The video has no shots.';
  if (segs.some((s) => !s.videoUrl)) return 'Every shot needs its clip before the video can be a template.';
  if (Math.abs((run.audioSeconds ?? 0) - p.durationS) >= 0.1) {
    return 'This video does not follow its reference shot for shot (shots added or removed), so it cannot be a template.';
  }
  return null;
}

async function postHandler(req: Request) {
  const body = await req.json().catch(() => ({}));
  const projectId = typeof body?.projectId === 'string' ? body.projectId : '';
  const name = String(body?.name ?? '')
    .trim()
    .slice(0, 120);
  if (!projectId) return NextResponse.json({ error: 'Which video?' }, { status: 400 });
  if (!name) return NextResponse.json({ error: 'Give the template a name.' }, { status: 400 });
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'not found' }, { status: 404 });

  const [running] = await db
    .select()
    .from(templateSaves)
    .where(and(eq(templateSaves.projectId, projectId), eq(templateSaves.status, 'working')))
    .orderBy(desc(templateSaves.createdAt))
    .limit(1);
  if (running && view(running).status === 'working') return NextResponse.json({ save: view(running), already: true });

  const why = await cannotSave(projectId, brand.id);
  if (why) return NextResponse.json({ error: why }, { status: 400 });

  const user = await currentUser();
  const [save] = await db
    .insert(templateSaves)
    .values({
      brandId: brand.id,
      projectId,
      name,
      productKind: typeof body.productKind === 'string' ? body.productKind.trim().slice(0, 200) || null : null,
      description: typeof body.description === 'string' ? body.description.trim().slice(0, 1000) || null : null,
      createdBy: user?.id ?? null,
    })
    .returning();

  // In the background: the answer goes back now; the button polls GET.
  void (async () => {
    try {
      const { id: templateId } = await saveTemplateFromProject({ projectId, name, productKind: save.productKind, description: save.description });
      await stampCreator('template', templateId, user);
      // The preview as saved: later exports of the source video move previewUrl, not this.
      const [t] = await db.select({ preview: socialTemplates.previewUrl }).from(socialTemplates).where(eq(socialTemplates.id, templateId));
      if (t?.preview) await db.update(socialTemplates).set({ previewFrozenUrl: t.preview }).where(eq(socialTemplates.id, templateId));
      await db.update(templateSaves).set({ status: 'done', templateId, updatedAt: new Date() }).where(eq(templateSaves.id, save.id));
    } catch (err) {
      await db
        .update(templateSaves)
        .set({ status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 500), updatedAt: new Date() })
        .where(eq(templateSaves.id, save.id))
        .catch(() => {});
    }
  })();

  return NextResponse.json({ save: view(save) }, { status: 202 });
}

export async function GET(req: Request) {
  const projectId = new URL(req.url).searchParams.get('projectId') ?? '';
  const brand = await currentBrand();
  if (!projectId || !brand) return NextResponse.json({ save: null });
  const [s] = await db
    .select()
    .from(templateSaves)
    .where(and(eq(templateSaves.projectId, projectId), eq(templateSaves.brandId, brand.id)))
    .orderBy(desc(templateSaves.createdAt))
    .limit(1);
  return NextResponse.json({ save: s ? view(s) : null });
}

/** A retried call with the same Idempotency-Key answers once (lib/api/idempotency.ts). */
export const POST = withIdempotency(postHandler);
