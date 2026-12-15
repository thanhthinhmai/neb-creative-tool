import { PageHeader, PageShell } from '@/components/ui';
import { PostingCalendar } from '@/components/channels/PostingCalendar';

export const dynamic = 'force-dynamic';

/**
 * The posting calendar: videos tagged to our channels by planned time, a week
 * or a month at once (?view=month). The data comes from
 * /api/video-targets/calendar, in the browser's own days and hours.
 */
export default async function PostingCalendarPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const sp = await searchParams;
  return (
    <PageShell width="full">
      <PageHeader
        eyebrow="Channels"
        title="Posting calendar"
        back={{ href: '/channels', label: 'Channels' }}
        description="What goes out on our channels and when. Nothing is posted by the app: open a video to copy its caption and mark it as posted."
      />
      <PostingCalendar initialView={sp.view === 'month' ? 'month' : 'week'} />
    </PageShell>
  );
}
