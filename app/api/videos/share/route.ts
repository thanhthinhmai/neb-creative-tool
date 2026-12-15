import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { shareBaseUrl } from '@/lib/webhooks';
import { currentBrand } from '@/lib/db/brand';
import { runs } from '@/lib/db/schema';
import { requestViewer } from '@/lib/api/guard';
import { visibleRunIds } from '@/lib/channels/access';

/**
 * Share videos for review: { ids } → one link showing them all
 * (/share/video/<token>,<token>…). Each video keeps its own secret token, so
 * one can be unshared ({ ids, revoke: true }) without breaking the others.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const asked = (Array.isArray(body?.ids) ? body.ids : []).filter((v: unknown): v is string => typeof v === 'string').slice(0, 30);
  // Only videos this person may see (a member: theirs and their channels').
  const ids = await visibleRunIds(await requestViewer(), asked);
  if (!ids.length) return NextResponse.json({ error: 'Pick the videos to share.' }, { status: 400 });
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const rows = await db
    .select({ id: runs.id, shareToken: runs.shareToken })
    .from(runs)
    .where(and(eq(runs.brandId, brand.id), inArray(runs.id, ids)));
  if (body.revoke) {
    await db
      .update(runs)
      .set({ shareToken: null })
      .where(
        inArray(
          runs.id,
          rows.map((r) => r.id),
        ),
      );
    return NextResponse.json({ revoked: rows.length });
  }
  const tokens: string[] = [];
  for (const id of ids) {
    const r = rows.find((x) => x.id === id);
    if (!r) continue;
    const token = r.shareToken ?? randomBytes(12).toString('hex');
    if (!r.shareToken) await db.update(runs).set({ shareToken: token }).where(eq(runs.id, id));
    tokens.push(token);
  }
  // base: the address someone on another computer opens it on (null: none known, the page uses its own).
  return NextResponse.json({ tokens, path: tokens.length ? `/share/video/${tokens.join(',')}` : null, base: shareBaseUrl() });
}
