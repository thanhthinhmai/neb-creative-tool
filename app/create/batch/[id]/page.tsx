import { notFound } from 'next/navigation';
import { BatchView } from '@/components/create/BatchView';
import { pageMayOpen } from '@/lib/api/guard';

export const dynamic = 'force-dynamic';

/** A batch: each product's video, and the frames waiting for review. A member opens only the batches they may see (lib/channels/access.ts). */
export default async function BatchViewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await pageMayOpen('batch', id))) notFound();
  return <BatchView id={id} />;
}
