import Link from 'next/link';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { runs } from '@/lib/db/schema';
import { NotBuilt } from '@/components/ui/NotBuilt';
import { currentUser } from '@/lib/auth/server';
import { visibleRunSql, viewerOf } from '@/lib/channels/access';

export const dynamic = 'force-dynamic';

/** Pick a run to open. The editor always works on one run's timeline. */
export default async function EditorIndex() {
  let rows: (typeof runs.$inferSelect)[] = [];
  try {
    // Scoped to the brand, as /vsl and /api/runs are. Unscoped, the e2e
    // harness's runs — dozens per test pass — buried the user's own work.
    const brand = await currentBrand();
    rows = brand
      ? await db
          .select()
          .from(runs)
          // A member: theirs and the ones tagged to the channels they manage (lib/channels/access.ts).
          .where(and(eq(runs.brandId, brand.id), eq(runs.status, 'ready'), visibleRunSql(viewerOf(await currentUser()), 'runs')))
          .orderBy(desc(runs.createdAt))
          .limit(25)
      : [];
  } catch {
    return (
      <NotBuilt
        title="Editor"
        blurb="Database not reachable. Start it with docker compose up -d, then npm run db:migrate."
      />
    );
  }

  return (
    <div className="mx-auto max-w-[820px] px-8 py-8">
      <h1 className="text-[26px] font-semibold tracking-tight">Editor</h1>
      <p className="mt-1 text-[14.5px] text-ink-3">
        Open a finished run to swap clips, restyle captions and fix the ones that came back wrong.
      </p>

      {rows.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed border-black/[0.12] px-4 py-10 text-center text-[14px] text-ink-3">
          No finished runs yet.{' '}
          <Link href="/create" className="underline">
            Create one
          </Link>
          .
        </p>
      ) : (
        <div className="mt-5 space-y-2">
          {rows.map((r) => (
            <Link
              key={r.id}
              href={`/editor/${r.id}`}
              className="flex items-center justify-between rounded-xl border border-black/[0.07] bg-white px-4 py-3 hover:border-black/20"
            >
              <span>
                <span className="block text-[15px] font-medium">{r.name}</span>
                <span className="block text-[13px] text-ink-3">
                  {r.aspectRatio} · {r.characterStyleId} ·{' '}
                  {r.audioSeconds ? `${r.audioSeconds.toFixed(1)}s` : 'no audio'}
                </span>
              </span>
              <span className="text-[13.5px] text-ink-3">Open →</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
