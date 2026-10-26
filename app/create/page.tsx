import { Suspense } from 'react';
import { CreateWizard } from '@/components/create/CreateWizard';

export default function Page() {
  // The wizard reads ?project= (useSearchParams), which needs a Suspense boundary.
  return (
    <Suspense fallback={<p className="p-8 text-[14.5px] text-ink-3">Loading…</p>}>
      <CreateWizard />
    </Suspense>
  );
}
