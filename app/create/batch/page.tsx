import { Suspense } from 'react';
import { BatchCreate } from '@/components/create/BatchCreate';

export const dynamic = 'force-dynamic';

/** One template, many products: ?template=<id> picks it. */
export default function BatchPage() {
  return (
    <Suspense fallback={null}>
      <BatchCreate />
    </Suspense>
  );
}
