import { and, eq, isNull, isNotNull } from 'drizzle-orm';
import { db } from '../db';
import { socialTemplates } from '../db/schema';

/**
 * A template's preview as it was saved. previewUrl follows every later export
 * of the source video (lib/render/render.ts), the recipe does not — so the
 * first preview a template gets is kept in previewFrozenUrl and shown from
 * then on. Templates saved while the export was stale get theirs from the
 * export that followed the save.
 */
export async function freezePreviews(brandId: string): Promise<number> {
  const open = await db
    .select({ id: socialTemplates.id, preview: socialTemplates.previewUrl })
    .from(socialTemplates)
    .where(and(eq(socialTemplates.brandId, brandId), isNull(socialTemplates.previewFrozenUrl), isNotNull(socialTemplates.previewUrl)));
  for (const t of open) await db.update(socialTemplates).set({ previewFrozenUrl: t.preview }).where(eq(socialTemplates.id, t.id));
  return open.length;
}
