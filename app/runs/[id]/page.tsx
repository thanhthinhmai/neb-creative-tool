import { RunProgress } from '@/components/RunProgress';
import { PageShell } from '@/components/ui';

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PageShell width="default">
      {/* The header lives in RunProgress: its name, mode and editor link all
          come from the run, which only the client-side poll has. */}
      <RunProgress runId={id} />
    </PageShell>
  );
}
