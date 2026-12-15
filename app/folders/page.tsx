import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { currentUser } from '@/lib/auth/server';
import { listFolders, unfiledCount } from '@/lib/library/folders';
import { mayChange } from '@/lib/library/creator';
import { viewerOf } from '@/lib/channels/access';
import { FoldersGrid, type FolderCard } from '@/components/folders/FoldersGrid';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * Library folders: named groups of videos across runs (a campaign, a client,
 * a product). A folder opens as the Videos list filtered to it; videos are
 * filed from their ⋯ menu on Videos, or several at once from the selection bar.
 */
export default async function FoldersPage() {
  const user = await currentUser();
  let cards: FolderCard[] = [];
  let unfiled = 0;
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) {
      // Counts of the videos this person's library shows (a member: theirs and their channels').
      const viewer = viewerOf(user);
      const list = await listFolders(brand.id, viewer);
      unfiled = await unfiledCount(brand.id, viewer);
      cards = list.map((f) => ({ id: f.id, name: f.name, count: f.count, cover: f.cover, canChange: mayChange(user, f.createdBy) }));
    }
  } catch (err) {
    dbError = describeDbError(err);
  }
  return (
    <PageShell width="wide">
      <PageHeader eyebrow="Library" title="Folders" description="Group videos by campaign, client or product. Open a folder to see its videos; file videos from their ⋯ menu on Videos." />
      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}
      <FoldersGrid folders={cards} unfiled={unfiled} />
    </PageShell>
  );
}
