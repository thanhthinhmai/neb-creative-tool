import { notFound } from 'next/navigation';
import { desc, eq } from 'drizzle-orm';
import { db, describeDbError } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange } from '@/lib/library/creator';
import { getChannel, listChannelVideos, type ChannelVideoItem, type VideoSort } from '@/lib/channels/store';
import type { ChannelKind, Platform } from '@/lib/channels/platform';
import { ChannelDetail } from '@/components/channels/ChannelDetail';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * One channel: its videos with their numbers over time and ×median score.
 * Our channels link each post to the app video it is; competitors' outliers
 * go to Video Ads with "Clone this".
 */
export default async function ChannelPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sort?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const sort: VideoSort = sp.sort === 'views' || sp.sort === 'score' ? sp.sort : 'recent';
  let dbError: string | null = null;
  let data: { channel: NonNullable<Awaited<ReturnType<typeof getChannel>>>; videos: ChannelVideoItem[]; runs: { id: string; name: string }[] } | null = null;
  let missing = false;
  try {
    const brand = await currentBrand();
    const channel = brand ? await getChannel(brand.id, id) : null;
    if (!channel) missing = true;
    else {
      const [videos, runList] = await Promise.all([
        listChannelVideos(channel.id, sort),
        // App videos to link a post to: the latest of the brand.
        channel.kind === 'own'
          ? db.select({ id: runs.id, name: runs.name }).from(runs).where(eq(runs.brandId, channel.brandId)).orderBy(desc(runs.createdAt)).limit(300)
          : Promise.resolve([]),
      ]);
      data = { channel, videos, runs: runList };
    }
  } catch (err) {
    dbError = describeDbError(err);
  }
  if (missing) notFound();
  if (!data)
    return (
      <PageShell>
        <PageHeader eyebrow="Channel" title="Channel" back={{ href: '/channels' }} />
        <Notice tone="warn">Database not reachable: {dbError}</Notice>
      </PageShell>
    );
  const c = data.channel;
  const user = await currentUser();
  return (
    <PageShell width="wide">
      <ChannelDetail
        channel={{
          id: c.id,
          platform: c.platform as Platform,
          kind: c.kind as ChannelKind,
          url: c.url,
          handle: c.handle,
          name: c.name,
          note: c.note,
          followers: c.followerCount,
          medianViews: c.medianViews,
          lastScanAt: c.lastScanAt?.toISOString() ?? null,
          lastScanError: c.lastScanError,
          canChange: mayChange(user, c.createdBy),
        }}
        videos={data.videos}
        runs={data.runs}
        sort={sort}
      />
    </PageShell>
  );
}
