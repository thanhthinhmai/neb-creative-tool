import { inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects, runs } from '@/lib/db/schema';
import { ShareVideoReview } from '@/components/videos/ShareVideoReview';

export const dynamic = 'force-dynamic';

/** Shared videos for review: only what the link's tokens name, nothing else of the app. */
export default async function ShareVideoPage({ params }: { params: Promise<{ tokens: string }> }) {
  const { tokens } = await params;
  const list = decodeURIComponent(tokens)
    .split(',')
    .filter((t) => /^[0-9a-f]{24}$/.test(t))
    .slice(0, 30);
  const rows = list.length
    ? await db.select({ id: runs.id, name: runs.name, review: runs.review, shareToken: runs.shareToken }).from(runs).where(inArray(runs.shareToken, list))
    : [];
  const exports = rows.length
    ? await db
        .select({ runId: projects.runId, url: projects.exportUrl, at: projects.exportedAt })
        .from(projects)
        .where(
          inArray(
            projects.runId,
            rows.map((r) => r.id),
          ),
        )
    : [];
  const videos = list
    .map((t) => rows.find((r) => r.shareToken === t))
    .filter((r): r is (typeof rows)[number] => Boolean(r))
    .map((r) => {
      const e = exports.find((x) => x.runId === r.id);
      return { token: r.shareToken!, name: r.name, url: e?.url ?? null, exportedAt: e?.at?.toISOString() ?? null, review: r.review ?? null };
    });
  return <ShareVideoReview videos={videos} />;
}
