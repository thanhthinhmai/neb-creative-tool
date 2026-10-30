import { PageShell } from '@/components/ui';
import { EditWorkspace } from '@/components/editVideo/EditWorkspace';

export const dynamic = 'force-dynamic';

/** One uploaded video, edited by chat. */
export default async function EditVideoWorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PageShell width="full">
      <EditWorkspace id={id} />
    </PageShell>
  );
}
