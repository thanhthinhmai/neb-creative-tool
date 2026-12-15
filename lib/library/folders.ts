import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db';
import { folders, runs } from '../db/schema';
import { visibleRunSql } from '../channels/access';
import type { Viewer } from '../channels/rules';

/**
 * Library folders (/folders): named groups of videos, per brand. A video is
 * filed in one folder at a time (runs.folder_id); deleting a folder leaves its
 * videos in the library, unfiled. Anyone signed in may file a video; renaming
 * or deleting a folder is for the owner or the person who made it.
 */

export interface FolderRow {
  id: string;
  name: string;
  createdBy: string | null;
  createdAt: Date;
  /** Videos filed in it. */
  count: number;
  /** The first frame of its newest video, for the folder's cover. */
  cover: string | null;
}

type Raw = Record<string, unknown>;
const rowsOf = (res: unknown): Raw[] => (res as { rows?: Raw[] }).rows ?? (res as Raw[]);

export const cleanFolderName = (v: unknown) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

/** Every folder of the brand by name, with its video count and cover (of the videos this viewer sees, when one is given). */
export async function listFolders(brandId: string, viewer?: Viewer): Promise<FolderRow[]> {
  const seen = viewer !== undefined ? visibleRunSql(viewer) : sql`true`;
  const raw = rowsOf(
    await db.execute(sql`
      select f.id, f.name, f.created_by, f.created_at,
        (select count(*)::int from runs r where r.folder_id = f.id and ${seen}) as n,
        (select s.frame_url from runs r join segments s on s.run_id = r.id and s.index = 0
          where r.folder_id = f.id and s.frame_url is not null and ${seen} order by r.created_at desc limit 1) as cover
      from folders f
      where f.brand_id = ${brandId}
      order by lower(f.name) asc, f.created_at asc`),
  );
  return raw.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    createdBy: (r.created_by as string | null) ?? null,
    createdAt: new Date(String(r.created_at)),
    count: Number(r.n ?? 0),
    cover: (r.cover as string | null) ?? null,
  }));
}

/** Videos of the brand in no folder (that this viewer sees, when one is given). */
export async function unfiledCount(brandId: string, viewer?: Viewer): Promise<number> {
  const seen = viewer !== undefined ? visibleRunSql(viewer) : sql`true`;
  const [row] = rowsOf(await db.execute(sql`select count(*)::int as n from runs r where r.brand_id = ${brandId} and r.folder_id is null and ${seen}`));
  return Number(row?.n ?? 0);
}

export async function getFolder(brandId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [f] = await db.select().from(folders).where(and(eq(folders.id, id), eq(folders.brandId, brandId)));
  return f ?? null;
}

/** Is a folder of this name already there (any case)? */
export async function nameTaken(brandId: string, name: string, except?: string): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(
      sql`select id from folders where brand_id = ${brandId} and lower(name) = lower(${name}) ${except ? sql`and id <> ${except}` : sql``} limit 1`,
    ),
  );
  return rows.length > 0;
}

/** File these videos of the brand in a folder (null = out of any folder). Returns how many moved. */
export async function fileVideos(brandId: string, ids: string[], folderId: string | null): Promise<number> {
  const list = ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!list.length) return 0;
  const moved = await db
    .update(runs)
    .set({ folderId })
    .where(and(eq(runs.brandId, brandId), inArray(runs.id, list)))
    .returning({ id: runs.id });
  return moved.length;
}
