import { NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs, socialProjects, socialTemplates } from '@/lib/db/schema';
import { isUuid, requestViewer } from '@/lib/api/guard';
import { runVisible } from '@/lib/channels/access';

/**
 * What "Remake for another product" starts from: a video made from a
 * reference (its Social project) gives its kind, format, reference video,
 * voice and words-on-screen, so /create opens on the product step with all
 * of it filled in. A video already saved as a template answers with that
 * template instead (no new analysis needed). Script videos (VSL wizard) have
 * no reference to remake from.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const brand = await currentBrand();
  const [run] = await db.select({ brandId: runs.brandId }).from(runs).where(eq(runs.id, id));
  if (!run || run.brandId !== brand?.id || !(await runVisible(await requestViewer(), id))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const [template] = await db
    .select({ id: socialTemplates.id })
    .from(socialTemplates)
    .where(and(eq(socialTemplates.sourceRunId, id), eq(socialTemplates.brandId, brand.id)))
    .orderBy(desc(socialTemplates.createdAt))
    .limit(1);
  const [p] = await db.select().from(socialProjects).where(eq(socialProjects.runId, id)).orderBy(desc(socialProjects.createdAt)).limit(1);
  if (!p) return NextResponse.json({ error: 'This video was made from a script, not a reference video — it cannot be remade from here yet.' }, { status: 409 });
  return NextResponse.json({
    templateId: template?.id ?? null,
    adKind: p.adKind,
    aspectRatio: p.aspectRatio,
    referenceVideoUrl: p.referenceVideoUrl,
    sourceUrl: p.sourceUrl,
    voiceId: p.voiceId,
    textMode: p.textMode,
    talent: p.talent,
    name: p.name,
  });
}
