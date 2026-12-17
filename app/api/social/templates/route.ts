import { NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs, socialTemplates } from '@/lib/db/schema';
import { freezePreviews } from '@/lib/library/templates';
import { makerNames, mayChange } from '@/lib/library/creator';
import { currentUser } from '@/lib/auth/server';
import { templateResults } from '@/lib/channels/templateResults';

/**
 * The brand's video templates, newest first, with what a card needs to choose
 * one well: the preview as it was saved (not the source video's later cuts),
 * the video it came from, who saved it, and how its videos did once posted
 * on our channels (results: null until one is linked to a post).
 */
export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ templates: [] });
  await freezePreviews(brand.id).catch(() => 0);
  const rows = await db.select().from(socialTemplates).where(eq(socialTemplates.brandId, brand.id)).orderBy(desc(socialTemplates.createdAt));
  const makers = await makerNames(rows.map((t) => t.createdBy));
  const user = await currentUser();
  const sources = rows.length
    ? new Map((await db.select({ id: runs.id, name: runs.name }).from(runs).where(eq(runs.brandId, brand.id))).map((r) => [r.id, r.name]))
    : new Map<string, string>();
  const results = rows.length ? await templateResults(brand.id).catch(() => new Map()) : new Map();
  return NextResponse.json({
    templates: rows.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      productKind: t.productKind,
      durationS: t.durationS,
      aspectRatio: t.aspectRatio,
      thumbnailUrl: t.thumbnailUrl,
      previewUrl: t.previewFrozenUrl ?? t.previewUrl,
      sourceRunId: t.sourceRunId && sources.has(t.sourceRunId) ? t.sourceRunId : null,
      sourceRunName: t.sourceRunId ? (sources.get(t.sourceRunId) ?? null) : null,
      createdBy: t.createdBy,
      createdByName: t.createdBy ? (makers.get(t.createdBy) ?? null) : null,
      canChange: mayChange(user, t.createdBy),
      sourceUrl: t.sourceUrl,
      shots: t.shots.length,
      createdAt: t.createdAt,
      adKind: t.adKind,
      audioSource: t.audioSource,
      // It speaks: a reference with a voiceover, rewritten for each product.
      hasVoice: Boolean(t.voiceLines?.some((l) => l.text.trim() || l.ref.trim()) || (t.referenceTranscript?.words.length ?? 0) >= 8),
      voiceId: t.voiceId,
      qcNotes: t.qcNotes,
      uses: t.uses,
      exampleProduct: t.exampleProduct,
      results: results.get(t.id) ?? null,
    })),
  });
}
