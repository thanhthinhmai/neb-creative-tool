import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { CreateWizard } from '@/components/create/CreateWizard';
import { pageMayOpen } from '@/lib/api/guard';

export default async function Page({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  // A draft a member may not see (someone else's, not tagged to a channel they manage) opens the app's
  // not-found page, as /social/[id] does, instead of an empty Shot plan step.
  const project = (await searchParams).project;
  if (typeof project === 'string' && project && !(await pageMayOpen('social', project))) notFound();
  // The wizard reads ?project= (useSearchParams), which needs a Suspense boundary.
  return (
    <Suspense fallback={<p className="p-8 text-[14.5px] text-ink-3">Loading…</p>}>
      <CreateWizard />
    </Suspense>
  );
}
