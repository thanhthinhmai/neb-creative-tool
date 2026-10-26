import { inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { staticAds } from '@/lib/db/schema';
import { ShareReview } from '@/components/static/ShareReview';

export const dynamic = 'force-dynamic';

/** Shared static ads for review: only what the link's tokens name, nothing else of the app. */
export default async function SharePage({ params }: { params: Promise<{ tokens: string }> }) {
  const { tokens } = await params;
  const list = decodeURIComponent(tokens)
    .split(',')
    .filter((t) => /^[0-9a-f]{24}$/.test(t))
    .slice(0, 30);
  const rows = list.length
    ? await db
        .select({ id: staticAds.id, name: staticAds.name, exports: staticAds.exports, review: staticAds.review, shareToken: staticAds.shareToken })
        .from(staticAds)
        .where(inArray(staticAds.shareToken, list))
    : [];
  const ads = list.map((t) => rows.find((r) => r.shareToken === t)).filter((r): r is (typeof rows)[number] => Boolean(r));
  return <ShareReview ads={ads.map((a) => ({ token: a.shareToken!, name: a.name, exports: a.exports, review: a.review ?? null }))} />;
}
