import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { socialProjects } from '@/lib/db/schema';
import { getStyle } from '@/lib/domain/styles';
import { ShotSpec } from '@/lib/social/schema';
import { startEndFrames, type StoredPlan } from '@/lib/social/build';
import { socialPipeline } from '@/lib/social/pipeline';
import { currentPriceSheet } from '@/lib/domain/priceSheet';
import { getVoice, isNoVoice } from '@/lib/domain/voices';
import { AD_KINDS } from '@/lib/voice/adapt';
import { getSetting } from '@/lib/settings/general';
import { recoverInterrupted, stillPreparing } from '@/lib/social/background';
import { notFound, socialInBrand } from '@/lib/api/guard';
import { dropProjectTargets } from '@/lib/channels/targets';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!(await socialInBrand(id))) return notFound('not found');
  // Left "analysing" by a restart: marked failed so the page can offer Try again.
  await recoverInterrupted([id]).catch(() => 0);
  const project = await socialInBrand(id);
  if (!project) return notFound('not found');
  // How shots will be made, and the unit prices, so the plan page shows the
  // fields that route uses and quotes what it will cost.
  const prices = currentPriceSheet();
  return NextResponse.json({
    project,
    pipeline: socialPipeline(),
    prices: { frameUsd: prices.imageUsd, copyFrameUsd: prices.replicaImageUsd ?? prices.imageUsd, videoUsdPerSec: prices.videoUsdPerSec, videoLengths: prices.videoLengths },
    freeLength: getSetting('VIDEO_PROVIDER') === 'grok',
    // Settings › QC & auto-fix: every copied shot gets its end frame too.
    startEndFrames: startEndFrames(),
  });
}

/**
 * Edits made on the plan page: a shot's spec (including an accepted
 * suggestion), shots removed, extra scenes included, the style, the name.
 * Nothing generates here.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null);
  const project = await socialInBrand(id);
  if (!project) return notFound('not found');
  if (project.runId) return NextResponse.json({ error: 'This clone has already been created.' }, { status: 409 });
  const plan = project.plan as unknown as StoredPlan | null;
  const patch: Record<string, unknown> = { updatedAt: new Date() };

  if (plan && body?.shot && typeof body.shot.refIndex === 'number') {
    // Partial: plans written before a field existed still take an edit.
    const spec = ShotSpec.partial().safeParse(body.shot.spec);
    if (!spec.success) return NextResponse.json({ error: 'bad shot spec' }, { status: 400 });
    plan.shots = plan.shots.map((s) => (s.refIndex === body.shot.refIndex ? { ...s, ...spec.data } : s));
  }
  if (plan && Array.isArray(body?.skipped)) plan.skipped = body.skipped.map(Number);
  if (plan && Array.isArray(body?.includedExtras)) plan.includedExtras = body.includedExtras.map(Number);
  if (plan) patch.plan = plan;
  if (typeof body?.styleId === 'string') {
    if (!getStyle(body.styleId)) return NextResponse.json({ error: 'unknown style' }, { status: 400 });
    patch.styleId = body.styleId;
  }
  if (['reference', 'music', 'none', 'voice'].includes(body?.audioSource)) patch.audioSource = body.audioSource;
  if (AD_KINDS.includes(body?.adKind)) patch.adKind = body.adKind;
  if (['onscreen', 'captions', 'none'].includes(body?.textMode)) patch.textMode = body.textMode;
  for (const k of ['productFacts', 'talent', 'brief'] as const) {
    if (typeof body?.[k] === 'string') patch[k] = body[k].trim().slice(0, 6000) || null;
  }
  if (typeof body?.voiceId === 'string') {
    if (!getVoice(body.voiceId) && !isNoVoice(body.voiceId)) return NextResponse.json({ error: 'unknown voice' }, { status: 400 });
    patch.voiceId = body.voiceId;
  }
  // Our spoken lines, edited: [{ index, text }] against the stored lines.
  if (Array.isArray(body?.voiceLines) && project.voiceLines) {
    const edits = new Map<number, string>(body.voiceLines.map((e: { index: number; text: string }) => [Number(e.index), String(e.text ?? '').slice(0, 400)]));
    patch.voiceLines = project.voiceLines.map((l, i) => (edits.has(i) ? { ...l, text: edits.get(i)! } : l));
  }
  if (typeof body?.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 120);

  const [updated] = await db.update(socialProjects).set(patch).where(eq(socialProjects.id, id)).returning();
  return NextResponse.json({ project: updated });
}

/**
 * Delete a clone: its plan and analysis. A run made from it is kept (it is in
 * the runs list and the editor, and a template may come from it); so are
 * templates saved from it, which carry their own copy of the recipe.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const project = await socialInBrand(id);
  if (!project) return notFound('not found');
  if (stillPreparing(project)) {
    return NextResponse.json({ error: 'It is still being prepared — delete it once that finishes.' }, { status: 409 });
  }
  // Its channel tags that never reached a run go with it (a run's own stay).
  await dropProjectTargets(id);
  await db.delete(socialProjects).where(eq(socialProjects.id, id));
  return NextResponse.json({ ok: true });
}
