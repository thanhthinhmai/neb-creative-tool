import { currentBrand } from '@/lib/db/brand';
import { describeDbError } from '@/lib/db';
import { currentUser } from '@/lib/auth/server';
import { mayChange } from '@/lib/library/creator';
import { listChannels } from '@/lib/channels/store';
import { managedOf, managerChoices, managersOf, viewerOf } from '@/lib/channels/access';
import { channelVisible } from '@/lib/channels/rules';
import { suggestionCounts } from '@/lib/channels/suggest';
import { ChannelsGrid, type ChannelCard } from '@/components/channels/ChannelsGrid';
import { TrendsView } from '@/components/channels/TrendsView';
import { Button, Notice, PageHeader, PageShell, PageTabs } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * The brand's social channels: ours, to see how what we post does over time,
 * and competitors', to spot the videos that did several times their usual
 * views and clone them. Read without signing in (lib/channels); scanned daily.
 * A member sees the channels of ours they manage and every competitor; the
 * owner sees all and sets who manages each of ours. Trends (?tab=trends): videos
 * rising in the niche, from competitors and from keywords (lib/trends).
 */
export default async function ChannelsPage({ searchParams }: { searchParams: Promise<{ tab?: string; platform?: string; q?: string; page?: string }> }) {
  const sp = await searchParams;
  const tab = sp.tab === 'competitors' ? 'competitors' : sp.tab === 'trends' ? 'trends' : 'own';
  const user = await currentUser();
  let cards: ChannelCard[] = [];
  let users: { id: string; username: string }[] | null = null;
  let dbError: string | null = null;
  try {
    const brand = await currentBrand();
    if (brand) {
      const viewer = viewerOf(user);
      const managed = await managedOf(viewer);
      const list = (await listChannels(brand.id)).filter((c) => channelVisible(viewer, c, managed));
      const managers = await managersOf(list.map((c) => c.id));
      // Ours: posts a scan found that are probably app videos waiting to go out there (lib/channels/suggest.ts).
      const suggested = await suggestionCounts(list.filter((c) => c.kind === 'own').map((c) => c.id));
      cards = list.map((c) => ({
        ...c,
        canChange: mayChange(user, c.createdBy),
        managers: managers.get(c.id) ?? [],
        managed: managed.includes(c.id),
        suggestions: suggested.get(c.id) ?? 0,
      }));
      // Only the owner sets managers: the people to pick from.
      if (user?.role === 'owner') users = (await managerChoices()).map((u) => ({ id: u.id, username: u.username }));
    }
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
        actions={
          <>
            <Button variant="secondary" href="/channels/calendar">
              Calendar
            </Button>
            <Button variant="secondary" href="/channels/report">
              Report
            </Button>
          </>
        }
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
          { id: 'trends', label: 'Trends', href: '/channels?tab=trends' },
        ]}
      />
      {tab === 'trends' ? (
        <TrendsView />
      ) : (
        <ChannelsGrid key={tab} channels={tab === 'own' ? own : rivals} kind={tab === 'own' ? 'own' : 'competitor'} users={users} member={user?.role === 'member'} platform={sp.platform} q={sp.q} page={Number(sp.page) || 1} />
      )}
    </PageShell>
  );
}
