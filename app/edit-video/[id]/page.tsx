import { notFound } from 'next/navigation';
import { PageShell } from '@/components/ui';
import { pageMayOpen } from '@/lib/api/guard';
import { EditWorkspace } from '@/components/editVideo/EditWorkspace';

export const dynamic = 'force-dynamic';

/** One uploaded video, edited by chat. */
export default async function EditVideoWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Made from a library video: a member opens it only when they may see that video.
  if (!(await pageMayOpen('edit', id))) notFound();
  return (
    <PageShell width="full">
      <EditWorkspace id={id} />
    </PageShell>
  );
}
