import { notFound } from 'next/navigation';
import { and, desc, eq } from 'drizzle-orm';
import { db, describeDbError } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs } from '@/lib/db/schema';
import { currentUser } from '@/lib/auth/server';
import { mayChange } from '@/lib/library/creator';
import { listChannelVideos, type ChannelRow, type ChannelVideoItem, type VideoSort } from '@/lib/channels/store';
import { managerChoices, managersOf, visibleChannel, visibleRunSql, viewerOf } from '@/lib/channels/access';
import { toPost, type ToPostItem } from '@/lib/channels/targets';
import { suggestionsOf, type SuggestionItem } from '@/lib/channels/suggest';
import type { ChannelKind, Platform } from '@/lib/channels/platform';
import { ChannelDetail } from '@/components/channels/ChannelDetail';
import { readMode } from '@/lib/channels/meta/connect';
import { Notice, PageHeader, PageShell } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * One channel: its videos with their numbers over time and ×median score.
 * Our channels link each post to the app video it is; competitors' outliers
 * go to Video Ads with "Clone this". Ours also list what is still to post
 * there (videos tagged to it) and who manages it. A member reaches only the
 * channels of ours they manage (else: not found) and every competitor.
 */
export default async function ChannelPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sort?: string; q?: string; page?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const sort: VideoSort = sp.sort === 'views' || sp.sort === 'score' ? sp.sort : 'recent';
  let dbError: string | null = null;
  let data: {
    channel: ChannelRow;
    videos: ChannelVideoItem[];
    runs: { id: string; name: string }[];
    toPost: ToPostItem[];
    managers: { id: string; username: string }[];
    users: { id: string; username: string }[] | null;
    suggestions: Record<string, SuggestionItem[]>;
  } | null = null;
  const user = await currentUser();
  const viewer = viewerOf(user);
  let missing = false;
  try {
    const brand = await currentBrand();
    const channel = brand ? await visibleChannel(brand.id, id, viewer) : null;
    if (!channel) missing = true;
    else {
      const own = channel.kind === 'own';
      const [videos, runList, waiting, managers, users, suggestions] = await Promise.all([
        listChannelVideos(channel.id, sort),
        // App videos to link a post to: the latest of the brand that this person sees.
        own
          ? db
              .select({ id: runs.id, name: runs.name })
              .from(runs)
              .where(and(eq(runs.brandId, channel.brandId), visibleRunSql(viewer, 'runs')))
              .orderBy(desc(runs.createdAt))
              .limit(300)
          : Promise.resolve([]),
        own ? toPost(channel.id) : Promise.resolve([]),
        own ? managersOf([channel.id]).then((m) => m.get(channel.id) ?? []) : Promise.resolve([]),
        // Only the owner sets managers: the people to pick from.
        own && user?.role === 'owner' ? managerChoices().then((l) => l.map((u) => ({ id: u.id, username: u.username }))) : Promise.resolve(null),
        // Posts the scan found that are probably app videos waiting to go out here.
        own ? suggestionsOf(channel.id) : Promise.resolve({}),
      ]);
      data = { channel, videos, runs: runList, toPost: waiting, managers, users, suggestions };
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
          reads: readMode(c),
          managers: data.managers,
        }}
        users={data.users}
        toPost={data.toPost}
        videos={data.videos}
        runs={data.runs}
        sort={sort}
        q={sp.q}
        page={Number(sp.page) || 1}
        suggestions={data.suggestions}
      />
    </PageShell>
  );
}
