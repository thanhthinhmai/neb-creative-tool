import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { staticAds } from '../db/schema';
import { removeExports } from './render';

/**
 * Earlier renders of a static ad. Every time new files replace the current
 * ones (render, redesign, QC fix, overlay export, carousel card, restore),
 * the current design + files + check + review become a version, so:
 *  - the files a reviewer approved or that ran are never deleted while kept;
 *  - an older version can be put back.
 * The review never carries over to new files: an approval is for what was seen.
 * The newest MAX versions are kept; older ones lose their files.
 */

export const MAX_VERSIONS = 15;

type Ad = typeof staticAds.$inferSelect;
export type Version = Ad['versions'][number];

/** The ad as it is now, as a version (null when it has no files yet). */
export function currentAsVersion(ad: Ad, note?: string): Version | null {
  if (!Object.keys(ad.exports ?? {}).length) return null;
  return {
    id: randomUUID(),
    at: (ad.exportedAt ?? ad.updatedAt ?? new Date()).toISOString(),
    spec: ad.spec ?? null,
    layout: ad.kind === 'overlay' ? ad.layout : null,
    exports: ad.exports,
    qc: (ad.qc as Record<string, unknown> | null) ?? null,
    review: ad.review ?? null,
    note,
  };
}

/**
 * New files in place of the current ones: the current state becomes a version
 * and the review is cleared. Files of versions that fall off the end are deleted.
 * `extra` are other fields to set in the same update.
 */
export async function replaceExports(ad: Ad, exports: Record<string, string>, extra: Partial<Ad> = {}, note?: string): Promise<void> {
  const prev = currentAsVersion(ad, note);
  const versions = prev ? [prev, ...(ad.versions ?? [])] : [...(ad.versions ?? [])];
  const kept = versions.slice(0, MAX_VERSIONS);
  const dropped = versions.slice(MAX_VERSIONS);
  await db
    .update(staticAds)
    .set({ ...extra, exports, exportedAt: new Date(), qc: null, review: null, versions: kept, updatedAt: new Date() })
    .where(eq(staticAds.id, ad.id));
  const stillUsed = new Set([...Object.values(exports), ...kept.flatMap((v) => Object.values(v.exports))]);
  await removeExports(
    dropped.flatMap((v) => Object.values(v.exports)),
    stillUsed,
  );
}

/** Put an older version back (the current one becomes a version in turn). Its review stays with it. */
export async function restoreVersion(adId: string, versionId: string): Promise<void> {
  const [ad] = await db.select().from(staticAds).where(eq(staticAds.id, adId));
  if (!ad) throw new Error('No such ad.');
  const v = (ad.versions ?? []).find((x) => x.id === versionId);
  if (!v) throw new Error('No such version.');
  const prev = currentAsVersion(ad, 'before restoring an older version');
  const versions = [...(prev ? [prev] : []), ...(ad.versions ?? []).filter((x) => x.id !== versionId)].slice(0, MAX_VERSIONS);
  await db
    .update(staticAds)
    .set({
      spec: v.spec ?? ad.spec,
      ...(ad.kind === 'overlay' && v.layout ? { layout: v.layout } : {}),
      exports: v.exports,
      exportedAt: new Date(v.at),
      qc: (v.qc as Ad['qc']) ?? null,
      review: v.review ?? null,
      versions,
      updatedAt: new Date(),
    })
    .where(eq(staticAds.id, adId));
}

/** Every file an ad holds — current and versions — for deleting the ad. */
export function allFiles(ad: Ad): string[] {
  return [...Object.values(ad.exports ?? {}), ...(ad.versions ?? []).flatMap((v) => Object.values(v.exports))];
}
