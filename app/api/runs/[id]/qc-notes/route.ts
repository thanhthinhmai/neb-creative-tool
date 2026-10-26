import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialProjects, socialTemplates } from '@/lib/db/schema';
import { notFound, runInBrand } from '@/lib/api/guard';

/**
 * What the frame and clip checks are told about a Social run beyond the
 * pictures (lib/social/clipQc.ts qcNotesFor):
 *   productFacts   confirmed by the user, kept on the clone
 *   templateNotes  for the whole template, and shotNotes for each of its shots
 *                  — kept on the template, so every later clone gets them
 */
async function load(runId: string) {
  const [project] = await db.select().from(socialProjects).where(eq(socialProjects.runId, runId));
  if (!project) return null;
  const [template] = project.templateId ? await db.select().from(socialTemplates).where(eq(socialTemplates.id, project.templateId)) : [];
  return { project, template: template ?? null };
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await runInBrand(id))) return notFound('not found');
  const found = await load(id);
  if (!found) return NextResponse.json({ social: false });
  const { project, template } = found;
  return NextResponse.json({
    social: true,
    projectId: project.id,
    productFacts: project.productFacts ?? '',
    templateId: template?.id ?? null,
    templateName: template?.name ?? null,
    templateNotes: template?.qcNotes ?? '',
    shotNotes: template ? [...template.shots].sort((a, b) => a.index - b.index).map((s) => s.qcNotes ?? '') : [],
  });
}

/** { productFacts } | { templateNotes } | { shot: { index, notes } } — free, nothing is redrawn. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!(await runInBrand(id))) return notFound('not a Social run');
  const found = await load(id);
  if (!found) return NextResponse.json({ error: 'not a Social run' }, { status: 404 });
  const { project, template } = found;

  // Everything is checked first, then written: no half-saved change.
  const facts = typeof body?.productFacts === 'string' ? (body.productFacts as string) : null;
  const tplNotes = typeof body?.templateNotes === 'string' ? (body.templateNotes as string) : null;
  const shotNotes = body?.shot && typeof body.shot.notes === 'string' ? (body.shot.notes as string) : null;
  if (facts === null && tplNotes === null && shotNotes === null) {
    return NextResponse.json({ error: 'Nothing to change.' }, { status: 400 });
  }
  const set: Partial<typeof socialTemplates.$inferInsert> = {};
  if (tplNotes !== null || shotNotes !== null) {
    if (!template) return NextResponse.json({ error: 'This run was not made from a template.' }, { status: 409 });
    if (tplNotes !== null) set.qcNotes = tplNotes.trim().slice(0, 4000) || null;
    if (shotNotes !== null) {
      const sorted = [...template.shots].sort((a, b) => a.index - b.index);
      const target = sorted[Number(body.shot.index)];
      if (!target) return NextResponse.json({ error: 'no such shot' }, { status: 400 });
      set.shots = template.shots.map((s) => (s.index === target.index ? { ...s, qcNotes: shotNotes.trim().slice(0, 2000) || null } : s));
    }
  }

  if (facts !== null) {
    await db
      .update(socialProjects)
      .set({ productFacts: facts.trim().slice(0, 4000) || null, updatedAt: new Date() })
      .where(eq(socialProjects.id, project.id));
  }
  if (template && Object.keys(set).length) await db.update(socialTemplates).set(set).where(eq(socialTemplates.id, template.id));
  return NextResponse.json({ ok: true });
}
