import { NextResponse } from 'next/server';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { conversations } from '@/lib/db/schema';

/** The brand's chats, newest first (the rail and its search). An Edit video project's chat lives on its Edit video page, not here. */
export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ conversations: [], brand: null });
  const rows = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.brandId, brand.id), sql`not exists (select 1 from edit_projects ep where ep.conversation_id = ${conversations.id})`))
    .orderBy(desc(conversations.updatedAt))
    .limit(200);
  return NextResponse.json({ conversations: rows, brand: { id: brand.id, name: brand.name } });
}
