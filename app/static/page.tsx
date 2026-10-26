import { Suspense } from 'react';
import { PageShell, Skeleton } from '@/components/ui';
import { StaticHome } from '@/components/static/StaticHome';

export default function Page() {
  // StaticHome reads ?clone= (useSearchParams), which needs a Suspense boundary.
  return (
    <Suspense
      fallback={
        <PageShell width="wide">
          <Skeleton className="mb-6 h-10 w-56" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="aspect-[4/5] w-full" />
            ))}
          </div>
        </PageShell>
      }
    >
      <StaticHome />
    </Suspense>
  );
}
