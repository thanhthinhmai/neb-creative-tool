import { NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { conversations } from '@/lib/db/schema';

/** The brand's chats, newest first (the rail and its search). */
export async function GET() {
  const brand = await currentBrand();
  if (!brand) return NextResponse.json({ conversations: [], brand: null });
  const rows = await db.select().from(conversations).where(eq(conversations.brandId, brand.id)).orderBy(desc(conversations.updatedAt)).limit(200);
  return NextResponse.json({ conversations: rows, brand: { id: brand.id, name: brand.name } });
}
