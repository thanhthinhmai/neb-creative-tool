import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { staticAds } from '@/lib/db/schema';
import { combine, matchAd, readExport, type Row } from '@/lib/static/results';
import { formFile, readUploads } from '@/lib/api/fetchUrl';

/**
 * Meta results onto the ads they belong to.
 *   multipart "file": an Ads Manager CSV export — rows matched by name are
 *     saved; the others come back to be matched by hand.
 *   JSON { assign: [{ adId, rows }] }: rows matched by hand.
 */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const ads = await db.select({ id: staticAds.id, name: staticAds.name }).from(staticAds).where(eq(staticAds.brandId, brand.id));
  const now = new Date().toISOString();
  const byAd = new Map<string, Row[]>();
  let unmatched: Row[] = [];

  if ((req.headers.get('content-type') ?? '').includes('application/json')) {
    const body = await req.json().catch(() => ({}));
    for (const a of Array.isArray(body.assign) ? body.assign : []) {
      if (!ads.some((x) => x.id === a.adId) || !Array.isArray(a.rows)) continue;
      byAd.set(a.adId, [...(byAd.get(a.adId) ?? []), ...a.rows]);
    }
  } else {
    const form = await req.formData().catch(() => null);
    // A file or an http(s) URL to the CSV (at most 20MB).
    const file = await readUploads(() => formFile(form, 'file', { kind: 'file', maxBytes: 20 * 1024 * 1024 }));
    if (file instanceof Response) return file;
    if (!(file instanceof File) || !file.size) return NextResponse.json({ error: 'Add the CSV exported from Ads Manager.' }, { status: 400 });
    let rows: Row[];
    try {
      rows = readExport(await file.text());
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
    }
    for (const r of rows) {
      const ad = matchAd(r, ads);
      if (ad) byAd.set(ad.id, [...(byAd.get(ad.id) ?? []), r]);
      else unmatched.push(r);
    }
    unmatched = unmatched.slice(0, 100);
  }

  for (const [adId, rows] of byAd) {
    await db
      .update(staticAds)
      .set({ results: { ...combine(rows), adName: [...new Set(rows.map((r) => r.adName))].join(' + ').slice(0, 200), importedAt: now } })
      .where(and(eq(staticAds.id, adId), eq(staticAds.brandId, brand.id)));
  }
  const matchedNames = byAd.size ? (await db.select({ name: staticAds.name }).from(staticAds).where(inArray(staticAds.id, [...byAd.keys()]))).map((a) => a.name) : [];
  return NextResponse.json({ matched: byAd.size, matchedNames, unmatched });
}
