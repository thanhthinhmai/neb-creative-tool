import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { currentBrand } from '@/lib/db/brand';
import { conversations, editProjects, runs, segments, socialProjects, socialTemplates, staticAds, videoBatches } from '@/lib/db/schema';

/**
 * Shared checks for routes that act on one row by id: the id must be a UUID
 * (Postgres throws on anything else, which used to surface as a 500) and the
 * row must belong to the brand the app acts on (lib/db/brand.ts). A row of
 * another brand answers exactly like a missing one, so ids cannot be probed.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(id: unknown): id is string {
  return typeof id === 'string' && UUID.test(id);
}

/** The 404 every "this id is not ours" answer uses. */
export function notFound(what = 'Not found.'): NextResponse {
  return NextResponse.json({ error: what }, { status: 404 });
}

async function brandId(): Promise<string | null> {
  return (await currentBrand())?.id ?? null;
}

/** A run of the current brand, or null. */
export async function runInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[run], brand] = await Promise.all([db.select().from(runs).where(eq(runs.id, id)), brandId()]);
  return run && run.brandId === brand ? run : null;
}

/** A shot whose run belongs to the current brand, with that run; or null. */
export async function segmentInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [seg] = await db.select().from(segments).where(eq(segments.id, id));
  if (!seg) return null;
  const run = await runInBrand(seg.runId);
  return run ? { segment: seg, run } : null;
}

export async function socialInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[row], brand] = await Promise.all([db.select().from(socialProjects).where(eq(socialProjects.id, id)), brandId()]);
  return row && row.brandId === brand ? row : null;
}

export async function templateInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[row], brand] = await Promise.all([db.select().from(socialTemplates).where(eq(socialTemplates.id, id)), brandId()]);
  return row && row.brandId === brand ? row : null;
}

export async function staticInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[row], brand] = await Promise.all([db.select().from(staticAds).where(eq(staticAds.id, id)), brandId()]);
  return row && row.brandId === brand ? row : null;
}

export async function batchInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[row], brand] = await Promise.all([db.select().from(videoBatches).where(eq(videoBatches.id, id)), brandId()]);
  return row && row.brandId === brand ? row : null;
}

export async function conversationInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[row], brand] = await Promise.all([db.select().from(conversations).where(eq(conversations.id, id)), brandId()]);
  return row && row.brandId === brand ? row : null;
}

/** An uploaded video being edited by chat (Edit video), of the current brand. */
export async function editInBrand(id: string) {
  if (!isUuid(id)) return null;
  const [[row], brand] = await Promise.all([db.select().from(editProjects).where(eq(editProjects.id, id)), brandId()]);
  return row && row.brandId === brand ? row : null;
}
