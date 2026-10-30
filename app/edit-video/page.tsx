import { PageHeader, PageShell } from '@/components/ui';
import { EditList } from '@/components/editVideo/EditList';

export const dynamic = 'force-dynamic';

/** Edit video: upload a video, then edit it by chatting with the video editor agent. */
export default function EditVideoPage() {
  return (
    <PageShell width="wide">
      <PageHeader eyebrow="Create" title="Edit video" description="Upload any video and tell the AI editor what to change: cut, reorder, trim, speed, text, captions, hide burned-in text, or change what is in a shot." />
      <EditList />
    </PageShell>
  );
}
