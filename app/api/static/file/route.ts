import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { localPath } from '@/lib/storage';
import { toJpeg } from '@/lib/static/jpg';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';

/**
 * Whether the file is one of the current brand's static ads' — a current
 * export, an earlier version's export, its picture, reference or a product
 * photo — or a static reference's picture. One indexed-by-brand query; the
 * jsonb lookups are exact matches on the stored URL, never a substring.
 */
async function ownsFile(brandId: string, u: string): Promise<boolean> {
  const rows = await db.execute(sql`
    select 1 from static_ads a
    where a.brand_id = ${brandId} and (
      a.image_url = ${u} or a.reference_url = ${u}
      or exists (select 1 from jsonb_each_text(coalesce(a.exports, '{}'::jsonb)) e where e.value = ${u})
      or exists (
        select 1 from jsonb_array_elements(coalesce(a.versions, '[]'::jsonb)) v, jsonb_each_text(coalesce(v->'exports', '{}'::jsonb)) e
        where e.value = ${u})
      or coalesce(a.reference_options, '[]'::jsonb) ? ${u}
      or coalesce(a.product->'photos', '[]'::jsonb) ? ${u}
    )
    union all
    select 1 from static_references r where r.brand_id = ${brandId} and r.image_url = ${u}
    limit 1`);
  return (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows).length > 0;
}

/**
 * One exported file to download: ?u=/generated/<file>.png&format=jpg|png&name=<file name>.
 * Only a file of the current brand's static ads (or static references) is served.
 * A JPEG is made from the PNG on the way out.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const u = q.get('u') ?? '';
  if (!/^\/generated\/[0-9a-f]+\.png$/.test(u)) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const brand = await currentBrand();
  if (!brand || !(await ownsFile(brand.id, u))) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const file = localPath(u);
  const png = file ? await readFile(file).catch(() => null) : null;
  if (!png) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const jpg = q.get('format') === 'jpg';
  // Letters of any language kept ("Áo thun"), only what file systems refuse is removed.
  const name = (q.get('name') ?? 'static-ad').normalize('NFC').replace(/[^\p{L}\p{N}\-. ]+/gu, '').trim().slice(0, 100) || 'static-ad';
  const ascii = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\w\-. ]+/g, '') || 'static-ad';
  const ext = jpg ? 'jpg' : 'png';
  const data = jpg ? await toJpeg(png) : png;
  return new NextResponse(new Uint8Array(data), {
    headers: {
      'content-type': jpg ? 'image/jpeg' : 'image/png',
      // filename= for old clients (accents dropped), filename*= with the real name for the rest.
      'content-disposition': `attachment; filename="${ascii}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`)}`,
    },
  });
}
