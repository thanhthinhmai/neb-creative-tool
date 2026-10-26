import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { and, count, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { staticAds } from '@/lib/db/schema';
import { save } from '@/lib/storage';
import { kickQueue, reapStale } from '@/lib/static/clone';
import { formFile, readUploads } from '@/lib/api/fetchUrl';

const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MAX = 15 * 1024 * 1024;

/**
 * The brand's ads, most recently changed first: ?limit= (default 48, at most
 * 500 — "Load more" asks for more), ?q= (in the name or the product's name),
 * ?status=ready|working|failed|queued|review (review = approved or changes
 * asked). Answers with the total, so the page knows there is more.
 */
export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ ads: [], total: 0 });
  await reapStale(brand.id);
  await kickQueue(brand.id);
  const p = new URL(req.url).searchParams;
  const limit = Math.min(500, Math.max(1, Number(p.get('limit')) || 48));
  const q = (p.get('q') ?? '').trim().slice(0, 100);
  const status = p.get('status');
  const where = and(
    eq(staticAds.brandId, brand.id),
    q ? or(ilike(staticAds.name, `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`), sql`${staticAds.product}->>'title' ilike ${`%${q}%`}`) : undefined,
    status === 'review' ? sql`${staticAds.review} is not null` : status && ['ready', 'working', 'failed', 'queued'].includes(status) ? eq(staticAds.status, status) : undefined,
  );
  const [ads, [{ n }]] = await Promise.all([
    db.select().from(staticAds).where(where).orderBy(desc(staticAds.updatedAt)).limit(limit),
    db.select({ n: count() }).from(staticAds).where(where),
  ]);
  return NextResponse.json({ ads, total: n });
}

/**
 * A static ad from an uploaded picture (form field "image", optional "name").
 * Kept at full size: the story export is 1920 px tall.
 */
export async function POST(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ error: 'No brand configured.' }, { status: 400 });
  const form = await req.formData().catch(() => null);
  // A file or an http(s) URL (downloaded with the same 15MB limit).
  const file = await readUploads(() => formFile(form, 'image', { kind: 'image', maxBytes: MAX }));
  if (file instanceof Response) return file;
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: 'Add a picture.' }, { status: 400 });
  const ext = TYPES[file.type];
  if (!ext) return NextResponse.json({ error: `"${file.name}" is not PNG, JPEG or WebP.` }, { status: 400 });
  if (file.size > MAX) return NextResponse.json({ error: `"${file.name}" is over 15MB.` }, { status: 400 });
  const data = Buffer.from(await file.arrayBuffer());
  const saved = await save({ data, ext, key: `static-picture|${createHash('sha256').update(data).digest('hex')}` });
  const name = String(form?.get('name') ?? '').trim() || file.name.replace(/\.[a-z0-9]+$/i, '') || 'Static ad';
  const [ad] = await db
    .insert(staticAds)
    .values({ brandId: brand.id, name: name.slice(0, 160), imageUrl: saved.url })
    .returning();
  return NextResponse.json({ ad }, { status: 201 });
}
