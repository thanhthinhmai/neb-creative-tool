import { BatchView } from '@/components/create/BatchView';

export const dynamic = 'force-dynamic';

/** A batch: each product's video, and the frames waiting for review. */
export default async function BatchViewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BatchView id={id} />;
}
