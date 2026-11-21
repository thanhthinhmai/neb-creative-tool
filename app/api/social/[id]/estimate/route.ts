import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialTemplates } from '@/lib/db/schema';
import { estimateClone, estimateTemplate, type StoredPlan } from '@/lib/social/build';
import type { DetectedShot } from '@/lib/social/video';
import { notFound, socialInBrand } from '@/lib/api/guard';

/**
 * What creating this video will cost — the same estimate the run holds
 * (lib/social/build.ts), so the creator shows the figure the server uses.
 * A clone from its current plan (skipped shots, extras); a template from its
 * shots. ?image=&video= are the models picked in the creator (none = the
 * defaults). Nothing generates here.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const p = await socialInBrand(id);
  const q = new URL(req.url).searchParams;
  const models = { imageProvider: q.get('image'), videoProvider: q.get('video') };
  if (!p) return notFound('not found');
  if (p.templateId) {
    const [t] = await db.select({ shots: socialTemplates.shots }).from(socialTemplates).where(eq(socialTemplates.id, p.templateId));
    if (!t) return NextResponse.json({ error: 'template not found' }, { status: 404 });
    return NextResponse.json({ estimate: estimateTemplate(t, models) });
  }
  const plan = p.plan as unknown as StoredPlan | null;
  const detected = ((p.analysis as { detected?: DetectedShot[] } | null)?.detected ?? []) as DetectedShot[];
  if (!plan || !detected.length) return NextResponse.json({ estimate: null });
  return NextResponse.json({ estimate: estimateClone(plan, detected, models) });
}
