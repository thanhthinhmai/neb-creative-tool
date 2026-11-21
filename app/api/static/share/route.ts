import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { shareBaseUrl } from '@/lib/webhooks';
import { staticAds } from '@/lib/db/schema';
import { notFound, staticInBrand } from '@/lib/api/guard';

/**
 * Share ads for review: { ids } → a link showing them all (/share/static/<token>,<token>…).
 * Each ad keeps its own secret token, so one ad can be unshared ({ ids, revoke: true }).
 * Every id must be one of the current brand's ads, or nothing is shared or unshared.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const ids: string[] = [...new Set((Array.isArray(body.ids) ? body.ids : []).filter((v: unknown): v is string => typeof v === 'string'))].slice(0, 30) as string[];
  if (!ids.length) return NextResponse.json({ error: 'Pick the ads to share.' }, { status: 400 });
  const ads = await Promise.all(ids.map((id: string) => staticInBrand(id)));
  if (ads.some((ad) => !ad)) return notFound('Some of these ads were not found.');
  const tokens: string[] = [];
  for (const ad of ads) {
    if (!ad) continue;
    if (body.revoke) {
      await db.update(staticAds).set({ shareToken: null }).where(eq(staticAds.id, ad.id));
      continue;
    }
    const token = ad.shareToken ?? randomBytes(12).toString('hex');
    if (!ad.shareToken) await db.update(staticAds).set({ shareToken: token }).where(eq(staticAds.id, ad.id));
    tokens.push(token);
  }
  // base: the address someone on another computer opens it on (null: none known, the page uses its own).
  return NextResponse.json({ tokens, path: tokens.length ? `/share/static/${tokens.join(',')}` : null, base: shareBaseUrl() });
}
