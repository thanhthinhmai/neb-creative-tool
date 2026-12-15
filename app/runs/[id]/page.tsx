import { RunProgress } from '@/components/RunProgress';
import { notFound } from 'next/navigation';
import { PageShell } from '@/components/ui';
import { pageMayOpen } from '@/lib/api/guard';

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A member opens only the videos they made or that are tagged to a channel they manage.
  if (!(await pageMayOpen('run', id))) notFound();
  return (
    <PageShell width="default">
      {/* The header lives in RunProgress: its name, mode and editor link all
          come from the run, which only the client-side poll has. */}
      <RunProgress runId={id} />
    </PageShell>
  );
}
