import { Suspense } from 'react';
import Link from 'next/link';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { db, describeDbError } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs as runsTable } from '@/lib/db/schema';
import { VslWizard } from '@/components/VslWizard';
import { RunCard } from '@/components/RunCard';
import { currentUser } from '@/lib/auth/server';
import { visibleRunSql, viewerOf } from '@/lib/channels/access';

export const dynamic = 'force-dynamic';

export default async function VslPage() {
  let runs: (typeof runsTable.$inferSelect)[] = [];
  let dbError: string | null = null;
  try {
    // Scoped to the brand, exactly as /api/runs is. This page used to select
    // every run in the database, so the e2e harness — which owns its own brand
    // precisely so it can never touch real work — filled the list with test
    // runs and pushed the user's own ads off the screen.
    const brand = await currentBrand();
    runs = brand
      ? await db
          .select()
          .from(runsTable)
          // Social clones (voiceId "social") and Edit video uploads ("upload") are runs too: they live on their own pages, not here.
          // A member: theirs and the ones tagged to the channels they manage (lib/channels/access.ts).
          .where(and(eq(runsTable.brandId, brand.id), notInArray(runsTable.voiceId, ['social', 'upload']), visibleRunSql(viewerOf(await currentUser()), 'runs')))
          .orderBy(desc(runsTable.createdAt))
          .limit(10)
      : [];
  } catch (err) {
    // Not err.message: drizzle's message is the whole SQL statement, which
    // tells the reader nothing about why it failed. See describeDbError.
    dbError = describeDbError(err);
  }

  return (
    <div className="mx-auto max-w-[1020px] px-8 py-8">
      <div className="mb-5 flex items-start justify-between">
        <div>
          <p className="mb-1 text-[12.5px] font-medium uppercase tracking-wide text-rose-500">
            Script → Ads · VSL
          </p>
          <h1 className="text-[28px] font-semibold tracking-tight">
            Turn a script into a finished ad
          </h1>
        </div>
        <Link
          href="/editor"
          className="rounded-lg border border-black/[0.1] px-3 py-1.5 text-[14px] text-ink-2 hover:bg-black/[0.02]"
        >
          Open Editor →
        </Link>
      </div>

      {dbError && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[14px] text-amber-800">
          <p className="font-medium">Database not reachable.</p>
          <p className="mt-0.5 font-mono text-[12.5px] opacity-70">{dbError}</p>
          <p className="mt-1.5">
            Start it with <code className="rounded bg-black/[0.06] px-1">docker compose up -d</code>,
            then <code className="rounded bg-black/[0.06] px-1">npm run db:migrate</code> and{' '}
            <code className="rounded bg-black/[0.06] px-1">npm run seed</code>.
          </p>
        </div>
      )}

      <Suspense fallback={null}>
        <VslWizard />
      </Suspense>

      <section className="mt-8">
        <h2 className="mb-3 text-[14.5px] font-medium text-ink-2">
          Runs <span className="ml-1 text-ink-4">{runs.length}</span>
        </h2>
        {runs.length === 0 ? (
          <p className="rounded-xl border border-dashed border-black/[0.12] px-4 py-8 text-center text-[14px] text-ink-3">
            No runs yet.
          </p>
        ) : (
          <div className="space-y-2.5">
            {runs.map((r) => (
              <RunCard key={r.id} run={r} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
