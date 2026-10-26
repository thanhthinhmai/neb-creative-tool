import { NextResponse } from 'next/server';
import { and, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { documents } from '@/lib/db/schema';

const KINDS = ['brand_brief', 'document', 'research', 'image', 'video'] as const;

/** The brand's saved documents, images and clips: GET ?kind=&q= (newest first). */
export async function GET(req: Request) {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ documents: [] });
  const url = new URL(req.url);
  const kind = url.searchParams.get('kind');
  const q = url.searchParams.get('q')?.trim();
  const where: SQL[] = [eq(documents.brandId, brand.id)];
  if (kind && (KINDS as readonly string[]).includes(kind)) where.push(eq(documents.kind, kind as (typeof KINDS)[number]));
  if (q) where.push(or(ilike(documents.title, `%${q}%`), ilike(documents.body, `%${q}%`))!);
  const rows = await db
    .select({
      id: documents.id,
      kind: documents.kind,
      title: documents.title,
      skill: documents.skill,
      mediaUrl: documents.mediaUrl,
      conversationId: documents.conversationId,
      createdAt: documents.createdAt,
      updatedAt: documents.updatedAt,
      body: documents.body,
    })
    .from(documents)
    .where(and(...where))
    .orderBy(desc(documents.updatedAt))
    .limit(200);
  // A snippet for the list; the full text comes with GET /documents/[id].
  return NextResponse.json({ documents: rows.map(({ body, ...d }) => ({ ...d, snippet: body.replace(/\s+/g, ' ').slice(0, 180) })) });
}
