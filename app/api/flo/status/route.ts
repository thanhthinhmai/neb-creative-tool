import { NextResponse } from 'next/server';
import { and, count, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { documents, runs } from '@/lib/db/schema';
import { floBackend, NO_CREDENTIALS_MESSAGE } from '@/lib/flo/agent';
import { chatModel } from '@/lib/anthropic';

/**
 * Before anyone types: can the AI Copywriter answer (and on which Claude), and
 * what it will read — the brand brief, saved documents, shipped scripts — so
 * the Context menu tells the truth.
 */
export async function GET() {
  const [backend, brand] = await Promise.all([floBackend(), currentBrand()]);
  let brief = false;
  let docs = 0;
  let projects = 0;
  if (brand) {
    const [[b], [d], [r]] = await Promise.all([
      db
        .select({ n: count() })
        .from(documents)
        .where(and(eq(documents.brandId, brand.id), eq(documents.kind, 'brand_brief'))),
      db.select({ n: count() }).from(documents).where(eq(documents.brandId, brand.id)),
      db.select({ n: count() }).from(runs).where(eq(runs.brandId, brand.id)),
    ]);
    brief = b.n > 0;
    docs = d.n;
    projects = r.n;
  }
  return NextResponse.json({
    backend,
    ready: Boolean(backend),
    message: backend ? null : NO_CREDENTIALS_MESSAGE,
    context: { brief, documents: docs, projects },
    /** The model a new chat starts on (Settings › General › Claude model · chats). */
    defaultModel: chatModel(),
  });
}
