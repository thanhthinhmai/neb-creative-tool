import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { currentUser } from '@/lib/auth/server';
import { mayChange } from '@/lib/library/creator';
import { listChannels } from '@/lib/channels/store';
import { ChannelsGrid, type ChannelCard } from '@/components/channels/ChannelsGrid';
import { Notice, PageHeader, PageShell, PageTabs } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * The brand's social channels: ours, to see how what we post does over time,
 * and competitors', to spot the videos that did several times their usual
 * views and clone them. Read without signing in (lib/channels); scanned daily.
 */
export default async function ChannelsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab = sp.tab === 'competitors' ? 'competitors' : 'own';
  const user = await currentUser();
  let cards: ChannelCard[] = [];
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) cards = (await listChannels(brand.id)).map((c) => ({ ...c, canChange: mayChange(user, c.createdBy) }));
  } catch (err) {
    dbError = describeDbError(err);
  }
  const own = cards.filter((c) => c.kind === 'own');
  const rivals = cards.filter((c) => c.kind === 'competitor');
  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Library"
        title="Channels"
        description="Your TikTok, YouTube, Instagram and Facebook channels and your competitors': every video's views over time, and the ones that did far better than usual."
      />
      {dbError && (
        <Notice tone="warn" className="mb-4">
          Database not reachable: {dbError}
        </Notice>
      )}
      <PageTabs
        className="mb-5"
        value={tab}
        tabs={[
          { id: 'own', label: 'Our channels', count: own.length, href: '/channels' },
          { id: 'competitors', label: 'Competitors', count: rivals.length, href: '/channels?tab=competitors' },
        ]}
      />
      <ChannelsGrid channels={tab === 'own' ? own : rivals} kind={tab === 'own' ? 'own' : 'competitor'} />
    </PageShell>
  );
}
